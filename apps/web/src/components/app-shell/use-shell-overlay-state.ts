import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { getElectronShellBridge } from "@/adapters/electron";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  readStoredOnboardingCompleted,
  syncLaunchSplashChromeToDocument,
  type ShellOverlayPhase,
} from "@/lib/desktop-shell";
import {
  resolveLaunchSplashActive,
  resolveOnboardingCompletedKnown,
  resolveOnboardingVisible,
} from "@/lib/onboarding";
import type { DesktopSnapshot } from "@spiritagent/api/types";

/** Mounts a lazy dialog on its first open and keeps it mounted so Radix exit animations play cleanly. */
export function useLatchedOpen(open: boolean): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) {
    setMounted(true);
  }
  return mounted;
}

export interface UseShellOverlayStateParams {
  snapshot: DesktopSnapshot | null;
  onboardingCompleted: boolean;
  hostConnectionError: string;
  runtimeError: string;
  authGateBlocksLaunchSplash: boolean;
  saveSettingsPatch: DesktopRuntime["saveSettingsPatch"];
}

export interface ShellOverlayState {
  launchSplashActive: boolean;
  onboardingVisible: boolean;
  onboardingOverlayUp: boolean;
  shellUnderlayHidden: boolean;
  setLaunchSplashPhase: (phase: ShellOverlayPhase) => void;
  setOnboardingPhase: (phase: ShellOverlayPhase) => void;
  handleOnboardingDone: () => Promise<boolean>;
}

/**
 * Coordinates the fullscreen LaunchSplash and OnboardingWizard overlay lifecycles so document
 * chrome classes and Electron window reveal stay synchronized across both overlays.
 */
export function useShellOverlayState({
  snapshot,
  onboardingCompleted,
  hostConnectionError,
  runtimeError,
  authGateBlocksLaunchSplash,
  saveSettingsPatch,
}: UseShellOverlayStateParams): ShellOverlayState {
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [launchSplashPhase, setLaunchSplashPhase] = useState<ShellOverlayPhase>("gone");
  const [onboardingPhase, setOnboardingPhase] = useState<ShellOverlayPhase>("gone");
  const onboardingDonePromiseRef = useRef<Promise<boolean> | null>(null);
  const [prevAuthGateBlocksLaunchSplash, setPrevAuthGateBlocksLaunchSplash] = useState(
    authGateBlocksLaunchSplash,
  );
  if (prevAuthGateBlocksLaunchSplash !== authGateBlocksLaunchSplash) {
    setPrevAuthGateBlocksLaunchSplash(authGateBlocksLaunchSplash);
    if (authGateBlocksLaunchSplash) {
      setLaunchSplashPhase("gone");
      setOnboardingPhase("gone");
    }
  }

  // Snapshot is the source of truth once ready. Before that, a sync on-disk read (same pattern as
  // translucency) is the only allowed source: the settings default onboardingCompleted:false must
  // not flash OOBE for returning users, but first-run must not wait for snapshot behind LaunchSplash.
  const onboardingCompletedKnown = resolveOnboardingCompletedKnown({
    snapshotReady: snapshot != null,
    snapshotOnboardingCompleted: onboardingCompleted,
    storedOnboardingCompleted: snapshot == null ? readStoredOnboardingCompleted() : undefined,
  });
  const onboardingVisible =
    !authGateBlocksLaunchSplash &&
    resolveOnboardingVisible({
      snapshotReady: onboardingCompletedKnown.known,
      onboardingCompleted: onboardingCompletedKnown.completed,
      dismissedThisSession: onboardingDismissed,
    });
  const launchSplashActive =
    !authGateBlocksLaunchSplash &&
    resolveLaunchSplashActive({
      snapshotReady: snapshot != null,
      onboardingVisible,
      hasHostError: Boolean(hostConnectionError.trim()),
      hasRuntimeError: Boolean(runtimeError.trim()),
    });

  /**
   * The child's onPhaseChange writes back only in a layout effect; the parent state initial value is gone.
   * If we only trusted the child phase, the first-frame sync would clear the spirit-launch-splash-active
   * already written by index.html / main, while within the same layout pass notifyLaunchSplashReady may
   * have already shown the window -> app-body would show through under translucency.
   * When active/visible is true and the child has not entered leaving yet, treat the overlay as still up (pending counts as running).
   */
  const launchSplashOverlayUp =
    !authGateBlocksLaunchSplash &&
    (launchSplashPhase === "running" ||
      launchSplashPhase === "leaving" ||
      (launchSplashActive && launchSplashPhase === "gone"));
  const onboardingOverlayUp =
    !authGateBlocksLaunchSplash &&
    (onboardingPhase === "running" ||
      onboardingPhase === "leaving" ||
      (onboardingVisible && onboardingPhase === "gone"));

  /**
   * Hide app-body while a fullscreen overlay (LaunchSplash / OOBE) is mounted: visual hiding uses the
   * spirit-launch-splash-active opacity rule in styles.css (keeps rasterization so the whole overlay layer
   * can fade out smoothly on exit); here we only add inert to block focus/pointer/screen readers —
   * not visibility:hidden, which suppresses painting, pushes app-body's first rasterization into the
   * exit window, and turns the exit animation into a hard cut.
   */
  const shellUnderlayHidden =
    launchSplashActive || onboardingVisible || launchSplashOverlayUp || onboardingOverlayUp;

  /**
   * The two fullscreen overlays share the same set of html classes (styles.css hides app-body during an overlay based on them),
   * so they must be derived at this single point: if each component synced on its own, the one whose phase is "gone"
   * would clear the still-running other's class on mount, leaking app-body during the launch overlay
   * (with Blur, the translucent tint would reveal the sidebar content).
   * pending (child phase still gone) maps to running to avoid clearing the class.
   */
  const shellOverlayPhase: ShellOverlayPhase = launchSplashOverlayUp
    ? launchSplashPhase === "leaving"
      ? "leaving"
      : "running"
    : onboardingOverlayUp
      ? onboardingPhase === "leaving"
        ? "leaving"
        : "running"
      : "gone";

  useLayoutEffect(() => {
    syncLaunchSplashChromeToDocument(shellOverlayPhase);
  }, [shellOverlayPhase]);

  useLayoutEffect(() => {
    if (launchSplashActive && !authGateBlocksLaunchSplash) {
      return;
    }
    if (onboardingVisible && onboardingPhase === "gone") {
      return;
    }
    getElectronShellBridge()?.notifyLaunchSplashReady();
  }, [authGateBlocksLaunchSplash, launchSplashActive, onboardingPhase, onboardingVisible]);

  const handleOnboardingDone = useCallback(async (): Promise<boolean> => {
    if (onboardingDonePromiseRef.current) {
      return onboardingDonePromiseRef.current;
    }
    const task = (async (): Promise<boolean> => {
      try {
        const saved = await saveSettingsPatch({ onboardingCompleted: true });
        if (saved === false) {
          return false;
        }
        setOnboardingDismissed(true);
        return true;
      } catch {
        return false;
      } finally {
        onboardingDonePromiseRef.current = null;
      }
    })();
    onboardingDonePromiseRef.current = task;
    return task;
  }, [saveSettingsPatch]);

  return {
    launchSplashActive,
    onboardingVisible,
    onboardingOverlayUp,
    shellUnderlayHidden,
    setLaunchSplashPhase,
    setOnboardingPhase,
    handleOnboardingDone,
  };
}
