import i18n from "@/lib/i18n";

export function formatSettingsTime(unixMs?: number, locale?: string): string {
  if (typeof unixMs !== "number") {
    return "—";
  }
  const activeLocale = locale || i18n.resolvedLanguage || i18n.language || undefined;
  return new Date(unixMs).toLocaleString(activeLocale, { hour12: false });
}
