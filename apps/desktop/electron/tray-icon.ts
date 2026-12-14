import { existsSync } from "node:fs";
import path from "node:path";

export const TRAY_ICON_DARWIN_FILE = "iconTemplate.png";
export const TRAY_ICON_WIN32_DARK_TASKBAR_FILE = "tray-win-dark-taskbar-32.png";
export const TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE = "tray-win-light-taskbar-32.png";

export interface TrayThemeSnapshot {
  shouldUseDarkColors: boolean;
  shouldUseDarkColorsForSystemIntegratedUI?: boolean;
}

/**
 * Resolves whether the Windows taskbar uses a dark surface.
 * Prefers Electron's system-integrated UI flag (Windows' SystemUsesLightTheme setting)
 * so overriding the app's in-window theme via nativeTheme.themeSource does not pick
 * the wrong tray icon contrast for the OS taskbar.
 */
export function shouldUseDarkWindowsTaskbar(theme: TrayThemeSnapshot): boolean {
  if (typeof theme.shouldUseDarkColorsForSystemIntegratedUI === "boolean") {
    return theme.shouldUseDarkColorsForSystemIntegratedUI;
  }
  return theme.shouldUseDarkColors;
}

export function resolveTrayIconFileName(
  platform: NodeJS.Platform,
  useDarkTaskbar: boolean,
): string {
  if (platform === "win32") {
    return useDarkTaskbar ? TRAY_ICON_WIN32_DARK_TASKBAR_FILE : TRAY_ICON_WIN32_LIGHT_TASKBAR_FILE;
  }
  return TRAY_ICON_DARWIN_FILE;
}

export function resolveTrayIconPath(options: {
  platform: NodeJS.Platform;
  useDarkTaskbar: boolean;
  searchDirs: readonly string[];
  fileExists?: (filePath: string) => boolean;
}): string | undefined {
  const fileExists = options.fileExists ?? existsSync;
  const fileName = resolveTrayIconFileName(options.platform, options.useDarkTaskbar);
  for (const dir of options.searchDirs) {
    const candidate = path.join(dir, fileName);
    if (fileExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}
