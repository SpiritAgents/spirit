export {
  DEFAULT_TRANSLUCENCY,
  isTranslucencyPreference,
  parseTranslucencyPreference,
  type TranslucencyPreference,
} from "@spiritagent/api/lib/translucency";
import type { TranslucencyPreference } from "@spiritagent/api/lib/translucency";

export const TRANSLUCENCY_PREFERENCES = [
  "off",
  "sidebar",
  "all",
] as const satisfies ReadonlyArray<TranslucencyPreference>;

/** Native window material (Win Mica / macOS Vibrancy) is active. */
export function isNativeTranslucencyEnabled(pref: TranslucencyPreference): boolean {
  return pref !== "off";
}

/** Main-content / Composer surfaces use the All-mode translucent tints. */
export function isContentTranslucencyEnabled(pref: TranslucencyPreference): boolean {
  return pref === "all";
}
