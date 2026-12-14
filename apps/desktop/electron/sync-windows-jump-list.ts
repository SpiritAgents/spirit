import path from "node:path";

import { app } from "electron";

import i18nHost from "@spiritagent/i18n/host";
import { buildWindowsJumpListCategories } from "../src/lib/windows-jump-list-build.js";
import type { SessionListItem } from "@spiritagent/api/types";

function resolveDevMainScript(): string | undefined {
  if (app.isPackaged || process.defaultApp !== true) {
    return undefined;
  }
  const entry = process.argv[1];
  if (!entry) {
    return undefined;
  }
  return path.resolve(entry);
}

const WINDOWS_JUMP_LIST_ICON_EXTENSIONS = new Set([".ico", ".exe", ".dll"]);

export function resolveSupportedJumpListIconPath(
  iconPath: string | undefined,
  execPath = process.execPath,
): string {
  const trimmed = iconPath?.trim();
  if (trimmed && WINDOWS_JUMP_LIST_ICON_EXTENSIONS.has(path.extname(trimmed).toLowerCase())) {
    return trimmed;
  }
  return execPath;
}

export async function syncWindowsJumpList(
  listSessions: () => Promise<unknown>,
  iconPath?: string,
): Promise<void> {
  if (process.platform !== "win32") {
    return;
  }

  const resolvedIcon = resolveSupportedJumpListIconPath(iconPath, process.execPath);
  let sessions: SessionListItem[] = [];
  try {
    const listed = await listSessions();
    sessions = Array.isArray(listed) ? (listed as SessionListItem[]) : [];
  } catch (error) {
    console.warn("[spirit-desktop] jump list listSessions failed:", error);
  }

  const categories = buildWindowsJumpListCategories({
    recentLabel: i18nHost.t("jumpList.recent"),
    newAgentLabel: i18nHost.t("jumpList.newThread"),
    sessions,
    execPath: process.execPath,
    iconPath: resolvedIcon,
    devMainScript: resolveDevMainScript(),
  });

  const result = app.setJumpList(categories);
  if (result !== "ok") {
    console.warn("[spirit-desktop] setJumpList returned", result);
  }
}
