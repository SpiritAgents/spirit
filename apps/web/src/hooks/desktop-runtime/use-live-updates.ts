import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useDesktopNotifyRefresh } from "@/hooks/useDesktopNotifyRefresh";
import { registerLocaleSwitchParticipant } from "@/lib/i18n";
import { applyConversationDelta } from "@/lib/live-update";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import {
  describeError,
  isRemoteWebHostClient,
  isWebHostAuthError,
  shouldRefreshDreamSessions,
  WEB_BUSY_POLL_INTERVAL_MS,
  webPollRequestForSnapshot,
} from "./helpers";
import type { DesktopRuntimeCore } from "./types";
import { fetchProviderState, type ProviderFetchResult } from "./use-provider-runtime";

export interface UseLiveUpdatesOptions {
  core: DesktopRuntimeCore;
  commitLocaleProviderState: (result: ProviderFetchResult) => void;
}

export type WebEventStreamState = "idle" | "connected" | "reconnecting";

export interface UseLiveUpdatesResult {
  webEventStreamHealthy: boolean;
  webHostReconnecting: boolean;
}

export function useLiveUpdates({
  core,
  commitLocaleProviderState,
}: UseLiveUpdatesOptions): UseLiveUpdatesResult {
  const {
    api,
    snapshot,
    snapshotRef,
    settingsRef,
    busyActionRef,
    webViewingSessionIdRef,
    localeSwitchInFlightRef,
    pendingUiLocaleRef,
    setRuntimeError,
    setWebHostAuthRequired,
    setSettings,
    applySnapshot,
    applySessionList,
    refreshSessions,
  } = core;

  const webEventStreamHasConnectedRef = useRef(false);
  const webEventStreamStateRef = useRef<WebEventStreamState>("idle");

  const subscribeWebEventStreamState = useCallback(
    (onStoreChange: () => void) => {
      webEventStreamHasConnectedRef.current = false;
      webEventStreamStateRef.current = "idle";
      if (!api || !isRemoteWebHostClient(api.kind) || !api.subscribeEventStreamHealth) {
        return () => {};
      }
      const unsubscribe = api.subscribeEventStreamHealth((healthy) => {
        if (healthy) {
          webEventStreamHasConnectedRef.current = true;
        }
        const nextState: WebEventStreamState = healthy
          ? "connected"
          : webEventStreamHasConnectedRef.current
            ? "reconnecting"
            : "idle";
        if (webEventStreamStateRef.current !== nextState) {
          webEventStreamStateRef.current = nextState;
          onStoreChange();
        }
      });
      return () => {
        unsubscribe();
        webEventStreamHasConnectedRef.current = false;
        webEventStreamStateRef.current = "idle";
      };
    },
    [api],
  );

  const getWebEventStreamState = useCallback((): WebEventStreamState => {
    if (!api || !isRemoteWebHostClient(api.kind) || !api.subscribeEventStreamHealth) {
      return "idle";
    }
    return webEventStreamStateRef.current;
  }, [api]);

  const webEventStreamState = useSyncExternalStore(
    subscribeWebEventStreamState,
    getWebEventStreamState,
    (): WebEventStreamState => "idle",
  );
  const webEventStreamHealthy = webEventStreamState === "connected";
  const webHostReconnecting = webEventStreamState === "reconnecting";

  /**
   * Remote Web clients only: fallback poll loop while busy when the `/api/events` stream is
   * disconnected/unhealthy. While the event stream is healthy, live updates arrive directly as
   * deltas without redundant polling.
   * Under Electron, streaming updates all go through host-throttled pushes (subscribeDreamUpdates), with no poll loop.
   */
  useEffect(() => {
    if (
      !api ||
      !isRemoteWebHostClient(api.kind) ||
      snapshot?.conversation.isBusy !== true ||
      webEventStreamHealthy
    ) {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        while (true) {
          if (cancelled) {
            break;
          }
          const pollRequest = webPollRequestForSnapshot(
            api.kind,
            snapshotRef.current,
            webViewingSessionIdRef.current,
          );
          const next = await api.poll(pollRequest);
          if (cancelled) {
            break;
          }
          applySnapshot(next);
          if (next.conversation.isBusy !== true) {
            const sessionItems = await api.listSessions();
            if (cancelled) {
              break;
            }
            applySessionList(sessionItems);
            const stillBusy = sessionItems.some((session) => session.isBusy === true);
            if (!stillBusy) {
              break;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, WEB_BUSY_POLL_INTERVAL_MS));
        }
      } catch (error) {
        if (!cancelled) {
          if (isRemoteWebHostClient(api.kind) && isWebHostAuthError(error)) {
            setWebHostAuthRequired(true);
            setRuntimeError("");
          } else {
            setRuntimeError(describeError(error));
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    api,
    applySessionList,
    applySnapshot,
    setRuntimeError,
    setWebHostAuthRequired,
    snapshot?.conversation.isBusy,
    snapshotRef,
    webEventStreamHealthy,
    webViewingSessionIdRef,
  ]);

  useEffect(() => {
    if (!api) {
      return;
    }

    // A delta that cannot be applied (stale base revision after renderer-side skips, fresh
    // bootstrap still in flight, …) must trigger exactly one full-snapshot resync.
    let resyncInFlight = false;
    const resyncFromFullSnapshot = () => {
      if (resyncInFlight) {
        return;
      }
      resyncInFlight = true;
      void api
        .poll()
        .then((full) => {
          applySnapshot(full);
        })
        .catch(() => {
          // The next delta failure retries the resync.
        })
        .finally(() => {
          resyncInFlight = false;
        });
    };

    return api.subscribeDreamUpdates(
      (update) => {
        let next: DesktopSnapshot | undefined;
        if (update.kind === "conversation-delta") {
          next = applyConversationDelta(snapshotRef.current ?? undefined, update);
          if (!next) {
            resyncFromFullSnapshot();
            return;
          }
        } else {
          next = update.snapshot;
        }
        const previous = snapshotRef.current;
        const prevSessionId = previous?.activeSession?.sessionId;
        const nextSessionId = next.activeSession?.sessionId;
        const blockForegroundSwap =
          api.kind === "electron" &&
          Boolean(prevSessionId) &&
          Boolean(nextSessionId) &&
          prevSessionId !== nextSessionId &&
          busyActionRef.current !== "session" &&
          busyActionRef.current !== "session-mutation";
        if (blockForegroundSwap && previous?.activeSession) {
          applySnapshot({
            ...next,
            activeSession: previous.activeSession,
            conversation: previous.conversation,
          });
        } else {
          applySnapshot(next);
        }
        const needRefreshSessions = previous ? shouldRefreshDreamSessions(previous, next) : false;
        if (needRefreshSessions) {
          void refreshSessions();
        }
      },
      (error) => {
        if (isRemoteWebHostClient(api.kind) && isWebHostAuthError(error)) {
          setWebHostAuthRequired(true);
          setRuntimeError("");
          return;
        }
        setRuntimeError(describeError(error));
      },
    );
  }, [
    api,
    applySnapshot,
    busyActionRef,
    refreshSessions,
    setRuntimeError,
    setWebHostAuthRequired,
    snapshotRef,
  ]);

  useEffect(() => {
    if (!api) {
      return;
    }
    return api.subscribeAutomationsUpdates((next) => {
      applySnapshot(next);
      void refreshSessions();
    });
  }, [api, applySnapshot, refreshSessions]);

  useEffect(() => {
    if (!api) {
      return;
    }
    return registerLocaleSwitchParticipant({
      async prepare(locale, preference) {
        localeSwitchInFlightRef.current += 1;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          localeSwitchInFlightRef.current = Math.max(0, localeSwitchInFlightRef.current - 1);
        };
        try {
          const [nextSnapshot, providerResult] = await Promise.all([
            api.syncLocale({ locale }).catch(() => null),
            fetchProviderState(api, locale),
          ]);
          return {
            commit() {
              release();
              if (nextSnapshot) {
                applySnapshot(nextSnapshot, {
                  fromLocaleCommit: true,
                  committedUiLocale: preference,
                });
              } else {
                pendingUiLocaleRef.current = preference;
                setSettings((current) => {
                  const updated = { ...current, uiLocale: preference };
                  settingsRef.current = updated;
                  return updated;
                });
              }
              commitLocaleProviderState(providerResult);
            },
            cancel() {
              release();
            },
          };
        } catch (error) {
          release();
          throw error;
        }
      },
    });
  }, [
    api,
    applySnapshot,
    commitLocaleProviderState,
    localeSwitchInFlightRef,
    pendingUiLocaleRef,
    setSettings,
    settingsRef,
  ]);

  const refreshFromHostPoll = useCallback(async () => {
    if (!api) {
      return;
    }
    try {
      const pollRequest = webPollRequestForSnapshot(
        api.kind,
        snapshotRef.current,
        webViewingSessionIdRef.current,
      );
      const next = await api.poll(pollRequest);
      applySnapshot(next);
      void refreshSessions();
    } catch {
      // ignore poll errors from notification refresh
    }
  }, [api, applySnapshot, refreshSessions, snapshotRef, webViewingSessionIdRef]);

  useDesktopNotifyRefresh(refreshFromHostPoll);

  return {
    webEventStreamHealthy,
    webHostReconnecting,
  };
}
