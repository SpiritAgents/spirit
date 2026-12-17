function isIosOrIpadOsNavigator(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return true;
  }
  return /Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1;
}

/** macOS desktop via `navigator.platform` / UA, rejecting iPhone, iPad, and iPadOS 13+ desktop-mode Macintosh UA. */
export function isMacNavigatorPlatform(): boolean {
  if (typeof navigator === "undefined" || isIosOrIpadOsNavigator()) {
    return false;
  }
  if (/Mac/i.test(navigator.platform)) {
    return true;
  }
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

export function ctrlLetterShortcutKbdKeys(key: string): readonly string[] {
  const letter = key.toUpperCase();
  return isMacNavigatorPlatform() ? ["⌃", letter] : ["Ctrl", letter];
}

export function modSlashShortcutKbdKeys(): readonly string[] {
  return isMacNavigatorPlatform() ? ["⌘", "/"] : ["Ctrl", "/"];
}
