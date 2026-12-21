import { useCallback, useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { useDesktopNotifyRefresh } from "@/hooks/useDesktopNotifyRefresh";
import { registerLocaleSwitchParticipant } from "@/lib/i18n";
import { applyConversationDelta } from "@/lib/live-update";
import type { DesktopLiveUpdate, DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";
import {
  describeError,
  isRemoteWebHostClient,
  isSessionNavigationAction,
  isWebHostAuthError,
  shouldRefreshDreamSessions,
  WEB_BUSY_POLL_INTERVAL_MS,
  webPollRequestForSnapshot,
} from "./helpers";
import type { DesktopRuntimeCore } from "./types";
import { fetchProviderState, type ProviderFetchResult } from "./use-provider-runtime";

export interface UseLiveUpdatesOptions {
  core: DesktopRuntimeCore;
  hasBusySession: boolean;
  commitLocaleProviderState: (result: ProviderFetchResult) => void;
}

export function useLiveUpdates({
  core,
  hasBusySession,
  commitLocaleProviderState,
}: UseLiveUpdatesOptions) {
  const {
    api,
    snapshotRef,
    refreshSessionsSeqRef,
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

  const webEventStreamHealthyRef = useRef(false);

  const subscribeWebEventStreamHealth = useCallback(
    (onStoreChange: () => void) => {
      if (!api || !isRemoteWebHostClient(api.kind) || !api.subscribeEventStreamHealth) {
        webEventStreamHealthyRef.current = false;
        return () => {};
      }
      return api.subscribeEventStreamHealth((healthy) => {
        if (webEventStreamHealthyRef.current !== healthy) {
          webEventStreamHealthyRef.current = healthy;
          onStoreChange();
        }
      });
    },
    [api],
  );

  const getWebEventStreamHealthy = useCallback(
    () =>
      Boolean(
        api &&
        isRemoteWebHostClient(api.kind) &&
        api.subscribeEventStreamHealth &&
        webEventStreamHealthyRef.current,
      ),
    [api],
  );

  const webEventStreamHealthy = useSyncExternalStore(
    subscribeWebEventStreamHealth,
    getWebEventStreamHealthy,
    () => false,
  );

  const getFallbackPollRequest = useEffectEvent((apiKind: string) =>
    webPollRequestForSnapshot(apiKind, snapshotRef.current, webViewingSessionIdRef.current),
  );
  const onFallbackSnapshot = useEffectEvent(
    (next: DesktopSnapshot, sessionItems?: SessionListItem[]) => {
      applySnapshot(next, { skipSessionListRefresh: sessionItems !== undefined });
      if (sessionItems) {
        applySessionList(sessionItems);
      }
    },
  );
  const onLiveUpdateError = useEffectEvent((apiKind: string, error: unknown) => {
    if (isRemoteWebHostClient(apiKind) && isWebHostAuthError(error)) {
      setWebHostAuthRequired(true);
      setRuntimeError("");
      return;
    }
    setRuntimeError(describeError(error));
  });

  /**
   * Remote Web clients only: fallback poll loop while any session is busy when the `/api/events`
   * stream is disconnected/unhealthy. While the event stream is healthy, live updates arrive
   * directly as deltas without redundant polling.
   * Under Electron, streaming updates all go through host-throttled pushes (subscribeDreamUpdates), with no poll loop.
   */
  useEffect(() => {
    if (!api || !isRemoteWebHostClient(api.kind) || !hasBusySession || webEventStreamHealthy) {
      return;
    }

    let cancelled = false;
    let sleepTimerId: ReturnType<typeof setTimeout> | undefined;
    let resolveSleep: (() => void) | undefined;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        if (cancelled) {
          resolve();
          return;
        }
        resolveSleep = resolve;
        sleepTimerId = setTimeout(() => {
          sleepTimerId = undefined;
          resolveSleep = undefined;
          resolve();
        }, ms);
      });

    void (async () => {
      try {
        while (true) {
          if (cancelled) {
            break;
          }
          const pollRequest = getFallbackPollRequest(api.kind);
          const next = await api.poll(pollRequest);
          if (cancelled) {
            break;
          }
          let sessionItems: SessionListItem[] | undefined;
          if (next.conversation.isBusy !== true) {
            // Complete listSessions() before applying the idle snapshot so React does not
            // tear down this effect mid-flight before session list updates commit.
            const seq = refreshSessionsSeqRef.current;
            try {
              const list = await api.listSessions();
              if (!cancelled && seq === refreshSessionsSeqRef.current) {
                // Only a committed poll can supersede an in-flight refresh.
                refreshSessionsSeqRef.current++;
                sessionItems = list;
              }
            } catch (error) {
              if (!cancelled && seq === refreshSessionsSeqRef.current) {
                onFallbackSnapshot(next);
                throw error;
              }
            }
            if (cancelled) {
              break;
            }
          }
          onFallbackSnapshot(next, sessionItems);
          if (sessionItems && !sessionItems.some((session) => session.isBusy === true)) {
            break;
          }
          await sleep(WEB_BUSY_POLL_INTERVAL_MS);
        }
      } catch (error) {
        if (!cancelled) {
          onLiveUpdateError(api.kind, error);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (sleepTimerId !== undefined) {
        clearTimeout(sleepTimerId);
        sleepTimerId = undefined;
      }
      resolveSleep?.();
      resolveSleep = undefined;
    };
  }, [api, hasBusySession, refreshSessionsSeqRef, webEventStreamHealthy]);

  const onDreamFullSnapshot = useEffectEvent((full: DesktopSnapshot) => {
    applySnapshot(full, { fromFullPush: true });
  });
  const onDreamUpdate = useEffectEvent(
    (apiKind: string, update: DesktopLiveUpdate, triggerResync: () => void) => {
      let next: DesktopSnapshot | undefined;
      if (update.kind === "conversation-delta") {
        next = applyConversationDelta(snapshotRef.current ?? undefined, update);
        if (!next) {
          triggerResync();
          return;
        }
      } else {
        next = update.snapshot;
      }
      const previous = snapshotRef.current;
      const prevSessionId = previous?.activeSession?.sessionId;
      const nextSessionId = next.activeSession?.sessionId;
      const blockForegroundSwap =
        apiKind === "electron" &&
        Boolean(prevSessionId) &&
        Boolean(nextSessionId) &&
        prevSessionId !== nextSessionId &&
        !isSessionNavigationAction(busyActionRef.current);
      if (blockForegroundSwap && previous?.activeSession) {
        applySnapshot({
          ...next,
          activeSession: previous.activeSession,
          conversation: previous.conversation,
        });
      } else {
        applySnapshot(next, { fromFullPush: update.kind !== "conversation-delta" });
      }
      const needRefreshSessions = previous ? shouldRefreshDreamSessions(previous, next) : false;
      if (needRefreshSessions) {
        void refreshSessions();
      }
    },
  );

  useEffect(() => {
    if (!api) {
      return;
    }

    let cancelled = false;
    // A delta that cannot be applied (stale base revision after renderer-side skips, fresh
    // bootstrap still in flight, …) must trigger exactly one full-snapshot resync.
    let resyncInFlight = false;
    const resyncFromFullSnapshot = () => {
      if (cancelled || resyncInFlight) {
        return;
      }
      resyncInFlight = true;
      void api
        .poll()
        .then((full) => {
          if (!cancelled) {
            onDreamFullSnapshot(full);
          }
        })
        .catch(() => {
          // The next delta failure retries the resync.
        })
        .finally(() => {
          resyncInFlight = false;
        });
    };

    const unsubscribe = api.subscribeDreamUpdates(
      (update) => {
        if (cancelled) {
          return;
        }
        onDreamUpdate(api.kind, update, resyncFromFullSnapshot);
      },
      (error) => {
        if (cancelled) {
          return;
        }
        onLiveUpdateError(api.kind, error);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [api]);

  const beginLocaleSwitchInFlight = useEffectEvent(() => {
    localeSwitchInFlightRef.current += 1;
  });
  const endLocaleSwitchInFlight = useEffectEvent(() => {
    localeSwitchInFlightRef.current = Math.max(0, localeSwitchInFlightRef.current - 1);
  });
  const commitLocaleSwitch = useEffectEvent(
    (
      nextSnapshot: DesktopSnapshot | null,
      preference: string,
      providerResult: ProviderFetchResult,
    ) => {
      if (nextSnapshot) {
        applySnapshot(nextSnapshot, {
          fromLocaleCommit: true,
          committedUiLocale: preference,
        });
      } else {
        pendingUiLocaleRef.current = preference;
        setSettings((current) => ({ ...current, uiLocale: preference }));
      }
      commitLocaleProviderState(providerResult);
    },
  );

  useEffect(() => {
    if (!api) {
      return;
    }
    let active = true;
    const unregister = registerLocaleSwitchParticipant({
      async prepare(locale, preference) {
        beginLocaleSwitchInFlight();
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          endLocaleSwitchInFlight();
        };
        try {
          const [nextSnapshot, providerResult] = await Promise.all([
            api.syncLocale({ locale }).catch(() => null),
            fetchProviderState(api, locale),
          ]);
          return {
            commit() {
              release();
              if (!active) {
                return;
              }
              commitLocaleSwitch(nextSnapshot, preference, providerResult);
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
    return () => {
      active = false;
      unregister();
    };
  }, [api]);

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
}
