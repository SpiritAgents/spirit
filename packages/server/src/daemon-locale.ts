import { readFileSync, statSync, type BigIntStats } from "node:fs";

import { configFilePath } from "@spiritagent/config";
import { resolveUiLocalePreference } from "@spiritagent/i18n";

/**
 * Guard window for filesystems with coarse timestamp resolution (e.g., Linux 1–4ms jiffies or
 * Windows 15.6ms timer ticks). Reads whose stat timestamps fall within this window of `Date.now()`
 * are not stored in the cache so rapid same-size in-place overwrites cannot leave stale entries.
 */
const RACY_STAT_WINDOW_MS = 25;
const MAX_CACHED_DATA_DIRS = 64;

interface CachedLocaleEntry {
  readonly statKey: string;
  readonly uiLocale: string | undefined;
}

const localeCache = new Map<string, CachedLocaleEntry>();

function statSignature(stats: BigIntStats): string {
  return `${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}:${stats.ino}`;
}

function isSettledStat(stats: BigIntStats, nowMs = Date.now()): boolean {
  const mtimeMs = Number(stats.mtimeNs / 1_000_000n);
  return mtimeMs <= nowMs && nowMs - mtimeMs >= RACY_STAT_WINDOW_MS;
}

function setCachedLocale(filePath: string, entry: CachedLocaleEntry): void {
  if (localeCache.size >= MAX_CACHED_DATA_DIRS && !localeCache.has(filePath)) {
    const oldestKey = localeCache.keys().next().value;
    if (oldestKey !== undefined) {
      localeCache.delete(oldestKey);
    }
  }
  localeCache.set(filePath, entry);
}

/**
 * Resolves the active UI locale for Daemon-hosted extensions and `spirit/access/resolve`
 * from `<spiritDataDir>/config.json` (`uiLocale`), falling back to the system language.
 */
export function resolveDaemonUiLocale(spiritDataDir: string): string {
  const filePath = configFilePath(spiritDataDir);
  try {
    const preStat = statSync(filePath, { bigint: true });
    const preKey = statSignature(preStat);
    const cached = localeCache.get(filePath);
    if (cached && cached.statKey === preKey) {
      return resolveUiLocalePreference(cached.uiLocale);
    }
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const uiLocale =
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { uiLocale?: unknown }).uiLocale === "string"
        ? (raw as { uiLocale: string }).uiLocale.trim() || undefined
        : undefined;
    const postStat = statSync(filePath, { bigint: true });
    const postKey = statSignature(postStat);
    if (preKey === postKey && isSettledStat(postStat)) {
      setCachedLocale(filePath, { statKey: postKey, uiLocale });
    } else {
      localeCache.delete(filePath);
    }
    return resolveUiLocalePreference(uiLocale);
  } catch {
    localeCache.delete(filePath);
    return resolveUiLocalePreference(undefined);
  }
}
