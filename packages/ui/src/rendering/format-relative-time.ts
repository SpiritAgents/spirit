const TIME_UNITS: ReadonlyArray<{ unit: Intl.RelativeTimeFormatUnit; seconds: number }> = [
  { unit: "year", seconds: 60 * 60 * 24 * 365 },
  { unit: "month", seconds: 60 * 60 * 24 * 30 },
  { unit: "week", seconds: 60 * 60 * 24 * 7 },
  { unit: "day", seconds: 60 * 60 * 24 },
  { unit: "hour", seconds: 60 * 60 },
  { unit: "minute", seconds: 60 },
  { unit: "second", seconds: 1 },
];

type RelativeTimeFormatter = {
  formatter: Intl.RelativeTimeFormat;
  locale: string;
};

// Rows in a list share a locale. Keep only the latest locale for each of the three styles.
const formatters = new Map<Intl.RelativeTimeFormatStyle, RelativeTimeFormatter>();

function getRelativeTimeFormatter(
  locale: string,
  style: Intl.RelativeTimeFormatStyle = "long",
): RelativeTimeFormatter {
  const trimmed = locale.trim() || "en-US";
  const cached = formatters.get(style);
  if (cached?.locale === trimmed) return cached;
  try {
    const entry = {
      formatter: new Intl.RelativeTimeFormat(trimmed, { numeric: "auto", style }),
      locale: trimmed,
    };
    formatters.set(style, entry);
    return entry;
  } catch {
    return {
      formatter: new Intl.RelativeTimeFormat("en-US", { numeric: "auto", style }),
      locale: "en-US",
    };
  }
}

/** Intl zh-Hans-CN relative time has no space by default (e.g. 3分钟前); unify with PR-timeline-style UI copy as “3 分钟前”. */
function addZhRelativeTimeSpaces(text: string): string {
  return text.replace(/(\d)([\u4e00-\u9fff])/g, "$1 $2");
}

export interface FormatRelativeTimeOptions {
  /** When provided, timestamps within 60 seconds of `nowMs` return this label instead of seconds. */
  justNowLabel?: string;
  /** Reference timestamp in Unix ms (defaults to `Date.now()`). */
  nowMs?: number;
  /** Intl relative-time length style (defaults to `"long"`). */
  style?: Intl.RelativeTimeFormatStyle;
}

export function formatRelativeTime(
  isoTimestamp: string,
  locale: string,
  options?: FormatRelativeTimeOptions,
): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return isoTimestamp;
  }

  const nowMs = options?.nowMs ?? Date.now();
  const deltaMs = parsed - nowMs;
  if (options?.justNowLabel && Math.abs(deltaMs) < 60_000) {
    return options.justNowLabel;
  }

  const { formatter, locale: resolvedLocale } = getRelativeTimeFormatter(locale, options?.style);
  const deltaSeconds = Math.round(deltaMs / 1000);

  for (const { unit, seconds } of TIME_UNITS) {
    if (Math.abs(deltaSeconds) >= seconds || unit === "second") {
      const value = Math.round(deltaSeconds / seconds);
      const formatted = formatter.format(value, unit);
      return resolvedLocale.toLowerCase().startsWith("zh")
        ? addZhRelativeTimeSpaces(formatted)
        : formatted;
    }
  }

  return isoTimestamp;
}
