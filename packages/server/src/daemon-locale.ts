import { readFileSync } from "node:fs";

import { configFilePath } from "@spiritagent/config";
import { resolveUiLocalePreference } from "@spiritagent/i18n";

/**
 * Resolves the active UI locale for Daemon-hosted extensions and `spirit/access/resolve`
 * from `<spiritDataDir>/config.json` (`uiLocale`), falling back to the system language.
 */
export function resolveDaemonUiLocale(spiritDataDir: string): string {
  try {
    const raw = JSON.parse(readFileSync(configFilePath(spiritDataDir), "utf8")) as unknown;
    const uiLocale =
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { uiLocale?: unknown }).uiLocale === "string"
        ? (raw as { uiLocale: string }).uiLocale.trim()
        : undefined;
    return resolveUiLocalePreference(uiLocale || undefined);
  } catch {
    return resolveUiLocalePreference(undefined);
  }
}
