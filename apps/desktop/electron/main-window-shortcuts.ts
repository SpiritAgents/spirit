export type MainWindowInputEventLike = {
  type: string;
  key: string;
  code?: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  isAutoRepeat?: boolean;
};

export type MainWindowInputShortcutAction =
  | "toggle-fullscreen"
  | "toggle-dev-tools"
  | "quit"
  | "reload"
  | "force-reload";

/**
 * Resolves main-process `before-input-event` shortcuts for `BrowserWindow`.
 * Windows removes the native menu (`Menu.setApplicationMenu(null)`), so window-level shortcuts
 * advertised in the custom title bar (`F11`, `Ctrl+Q`, and dev-only `Ctrl+R` / `Ctrl+Shift+R` /
 * `F12`) must be bound here instead.
 */
export function resolveMainWindowInputShortcut(
  input: MainWindowInputEventLike,
  options: {
    platform: NodeJS.Platform;
    isDevChrome: boolean;
  },
): MainWindowInputShortcutAction | null {
  if (input.type !== "keyDown" || input.isAutoRepeat) {
    return null;
  }

  const noModifiers = !input.control && !input.shift && !input.alt && !input.meta;
  if (options.platform === "win32" && noModifiers && input.key === "F11") {
    return "toggle-fullscreen";
  }

  if (options.isDevChrome && noModifiers && input.key === "F12") {
    return "toggle-dev-tools";
  }

  if (options.platform !== "win32" || !input.control || input.alt || input.meta) {
    return null;
  }

  const keyLower = input.key.toLowerCase();
  if (!input.shift && (keyLower === "q" || input.code === "KeyQ")) {
    return "quit";
  }

  if (options.isDevChrome && (keyLower === "r" || input.code === "KeyR")) {
    return input.shift ? "force-reload" : "reload";
  }

  return null;
}
