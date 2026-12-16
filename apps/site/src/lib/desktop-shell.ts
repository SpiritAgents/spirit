/** Current Desktop Electron host platform; `undefined` on Web or when no preload is injected. */
function desktopShellPlatform(): string | undefined {
  return typeof window !== "undefined" ? window.spiritDesktop?.platform : undefined;
}

/**
 * iPhone / iPad / iPod, including iPadOS 13+ which spoofs a Macintosh desktop UA.
 * Distinguished from macOS by `maxTouchPoints`: macOS browsers report 0 even with a
 * trackpad, while iPad reports a multi-touch screen.
 */
function isIosOrIpadOsNavigator(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return true;
  }
  return /Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1;
}

/** Web fallback when Electron preload did not inject a platform: macOS desktop only. */
function isMacOsDesktopNavigator(): boolean {
  if (typeof navigator === "undefined" || isIosOrIpadOsNavigator()) {
    return false;
  }
  if (/Mac/i.test(navigator.platform)) {
    return true;
  }
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

/**
 * Whether the current host is macOS desktop (not iOS / iPadOS).
 * Prefers Electron preload `platform === "darwin"`; when preload is absent (Web),
 * falls back to `navigator.platform` / UA and rejects iPhone, iPad, and iPadOS 13+
 * desktop-mode Macintosh UA.
 */
export function isMacDesktopPlatform(): boolean {
  const platform = desktopShellPlatform();
  if (platform !== undefined) {
    return platform === "darwin";
  }
  return isMacOsDesktopNavigator();
}

/**
 * Format a shortcut label for the current platform.
 * - macOS desktop: `mod` → `⌘`, joined without separators (e.g. `⌘N`)
 * - Windows / Linux / iOS / iPadOS: `mod` → `Ctrl`, joined with `+` (e.g. `Ctrl+N`)
 */
export function shortcutLabel(key: string): string {
  const letter = key.toUpperCase();
  return isMacDesktopPlatform() ? `⌘${letter}` : `Ctrl+${letter}`;
}

/** Cmd/Ctrl + letter shortcut keys for tooltip Kbd chips. */
export function modLetterShortcutKbdKeys(key: string): readonly string[] {
  const letter = key.toUpperCase();
  return isMacDesktopPlatform() ? ["⌘", letter] : ["Ctrl", letter];
}

/** Alt+Cmd / Ctrl+Alt + letter shortcut keys for tooltip Kbd chips. */
export function modAltLetterShortcutKbdKeys(key: string): readonly string[] {
  const letter = key.toUpperCase();
  return isMacDesktopPlatform() ? ["⌥", "⌘", letter] : ["Ctrl", "Alt", letter];
}

/** Cmd/Ctrl + bracket shortcut keys for history navigation tooltip Kbd chips. */
export function modBracketShortcutKbdKeys(bracket: "[" | "]"): readonly string[] {
  return isMacDesktopPlatform() ? ["⌘", bracket] : ["Ctrl", bracket];
}
