export interface CrashRecoveryWebContents {
  isDestroyed(): boolean;
  on(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
  reload(): void;
  reloadIgnoringCache(): void;
}

export interface CrashRecoveryWindow {
  isDestroyed(): boolean;
  webContents: CrashRecoveryWebContents;
}

type WillNavigateListener = (event: { preventDefault(): void }, url: string) => void;

interface WindowCrashRecoveryState {
  crashPageShown: boolean;
  reloadEntry?: () => Promise<void>;
  activeWillNavigateListener?: WillNavigateListener;
  destroyedCleanupAttached: boolean;
}

const recoveryStates = new WeakMap<CrashRecoveryWindow, WindowCrashRecoveryState>();

function getOrCreateState(window: CrashRecoveryWindow): WindowCrashRecoveryState {
  let state = recoveryStates.get(window);
  if (!state) {
    state = {
      crashPageShown: false,
      destroyedCleanupAttached: false,
    };
    recoveryStates.set(window, state);
  }
  return state;
}

export function registerWindowCrashRecovery(
  window: CrashRecoveryWindow,
  reloadEntry: () => Promise<void>,
): void {
  const state = getOrCreateState(window);
  state.reloadEntry = reloadEntry;
}

export function hasWindowCrashRecovery(window: CrashRecoveryWindow): boolean {
  return Boolean(recoveryStates.get(window)?.reloadEntry);
}

export function isWindowShowingCrashPage(window: CrashRecoveryWindow): boolean {
  return recoveryStates.get(window)?.crashPageShown === true;
}

export function detachCrashPageNavigationListener(window: CrashRecoveryWindow): void {
  const state = recoveryStates.get(window);
  if (!state?.activeWillNavigateListener) {
    return;
  }
  const listener = state.activeWillNavigateListener;
  state.activeWillNavigateListener = undefined;
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.removeListener("will-navigate", listener);
  }
}

export function markCrashPageShown(window: CrashRecoveryWindow, shown: boolean): void {
  const state = getOrCreateState(window);
  state.crashPageShown = shown;
  if (!shown) {
    detachCrashPageNavigationListener(window);
  }
}

export interface CrashPageNavigationHandlers {
  feedbackUrl: string;
  reloadUrl?: string;
  onOpenFeedback: (url: string) => void;
  onReload?: () => void;
}

/**
 * Installs a single `will-navigate` interceptor for the crash page after removing any previous
 * crash-page interceptor on the same window so repeated crash displays never stack listeners.
 */
export function attachCrashPageNavigationListener(
  window: CrashRecoveryWindow,
  handlers: CrashPageNavigationHandlers,
): () => void {
  detachCrashPageNavigationListener(window);
  const state = getOrCreateState(window);

  const listener: WillNavigateListener = (event, navUrl) => {
    if (navUrl === handlers.feedbackUrl) {
      event.preventDefault();
      handlers.onOpenFeedback(handlers.feedbackUrl);
      return;
    }
    if (handlers.reloadUrl && navUrl === handlers.reloadUrl && handlers.onReload) {
      event.preventDefault();
      handlers.onReload();
    }
  };

  state.activeWillNavigateListener = listener;
  window.webContents.on("will-navigate", listener);

  if (!state.destroyedCleanupAttached) {
    state.destroyedCleanupAttached = true;
    window.webContents.once("destroyed", () => {
      detachCrashPageNavigationListener(window);
    });
  }

  return () => {
    if (state.activeWillNavigateListener === listener) {
      detachCrashPageNavigationListener(window);
    }
  };
}

/**
 * Reloads the window: if currently showing the crash page, resets crash state and loads the real
 * application entry instead of reloading the `data:` URL; otherwise performs a normal reload.
 */
export function reloadOrRecoverWindow(
  window: CrashRecoveryWindow,
  options?: { ignoreCache?: boolean },
): boolean {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return false;
  }
  const state = recoveryStates.get(window);
  if (state?.crashPageShown && state.reloadEntry) {
    detachCrashPageNavigationListener(window);
    state.crashPageShown = false;
    void state.reloadEntry();
    return true;
  }
  if (options?.ignoreCache) {
    window.webContents.reloadIgnoringCache();
  } else {
    window.webContents.reload();
  }
  return false;
}
