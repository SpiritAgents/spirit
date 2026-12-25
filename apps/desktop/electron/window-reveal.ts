export const LAUNCH_SPLASH_REVEAL_FAILSAFE_MS = 8_000;

export interface RevealableWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  showInactive(): void;
  focus(): void;
  once(event: string, listener: () => void): unknown;
}

export interface WindowRevealOptions {
  platform?: NodeJS.Platform;
  inactive?: boolean;
  focusApp?: () => void;
  onFailsafeTimeout?: () => void;
}

const launchSplashFailsafeTimers = new WeakMap<RevealableWindow, NodeJS.Timeout>();

export function clearLaunchSplashRevealFailsafe(window: RevealableWindow): void {
  const timer = launchSplashFailsafeTimers.get(window);
  if (timer) {
    clearTimeout(timer);
    launchSplashFailsafeTimers.delete(window);
  }
}

export function revealWindowSafely(
  window: RevealableWindow,
  options?: Pick<WindowRevealOptions, "platform" | "focusApp" | "inactive">,
): boolean {
  clearLaunchSplashRevealFailsafe(window);
  if (window.isDestroyed() || window.isVisible()) {
    return false;
  }
  if (options?.inactive) {
    window.showInactive();
    return true;
  }
  window.show();
  if ((options?.platform ?? process.platform) === "darwin") {
    options?.focusApp?.();
  }
  window.focus();
  return true;
}

export function scheduleLaunchSplashRevealFailsafe(
  window: RevealableWindow,
  timeoutMs: number = LAUNCH_SPLASH_REVEAL_FAILSAFE_MS,
  options?: WindowRevealOptions,
): void {
  clearLaunchSplashRevealFailsafe(window);
  if (window.isDestroyed() || window.isVisible()) {
    return;
  }
  const clearTimer = () => {
    clearLaunchSplashRevealFailsafe(window);
  };
  window.once("show", clearTimer);
  window.once("closed", clearTimer);

  const timer = setTimeout(() => {
    launchSplashFailsafeTimers.delete(window);
    if (window.isDestroyed() || window.isVisible()) {
      return;
    }
    options?.onFailsafeTimeout?.();
    revealWindowSafely(window, options);
  }, timeoutMs);
  launchSplashFailsafeTimers.set(window, timer);
}

export interface InitialLoadFallbackOptions {
  load: () => Promise<void>;
  isWindowDestroyed: () => boolean;
  isCrashPageShown: () => boolean;
  onLoadFailed: (error: unknown) => void;
}

/**
 * Loads the initial renderer entry and falls back to the crash page if loading fails
 * before the crash page was already triggered (e.g., by an early `render-process-gone`).
 */
export async function loadInitialRendererEntry(
  options: InitialLoadFallbackOptions,
): Promise<boolean> {
  try {
    await options.load();
    return !options.isWindowDestroyed() && !options.isCrashPageShown();
  } catch (error) {
    if (!options.isWindowDestroyed() && !options.isCrashPageShown()) {
      options.onLoadFailed(error);
    }
    return false;
  }
}
