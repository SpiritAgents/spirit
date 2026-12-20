import type { i18n as I18nInstance, ThirdPartyModule } from "i18next";
import { interpolateWithCjkSpacing } from "@spiritagent/ui/cjk";

const INTERPOLATION_PLACEHOLDER_PATTERN = /\{\{-([^{}]+)\}\}|\{\{([^{}]+)\}\}/gu;

const wrappedInterpolators = new WeakSet<object>();

/**
 * Conservative fast UTF-16 code unit scan covering every Unicode Han, Hiragana, and Katakana code
 * point (`0x2E80..0x9FFF`, `0xF900..0xFAFF`, `0xFF66..0xFF9D`, and high surrogates
 * `0xD800..0xDBFF` for astral CJK blocks). Excludes ASCII, Latin, Cyrillic, Arabic, and Korean
 * Hangul (`0xAC00..0xD7AF`) with zero false negatives.
 */
function mayContainCjk(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x2e80) {
      continue;
    }
    if (
      code <= 0x9fff ||
      (code >= 0xd800 && code <= 0xdbff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff66 && code <= 0xff9d)
    ) {
      return true;
    }
  }
  return false;
}

type InterpolatorLike = {
  options?: {
    interpolation?: {
      prefix?: string;
      suffix?: string;
    };
  };
  interpolate: (
    str: string,
    data: Record<string, unknown>,
    lng: string,
    options?: Record<string, unknown>,
  ) => string;
};

/**
 * Wraps an i18next instance's interpolator so every `{{...}}` placeholder is spliced into its
 * template with CJK-aware boundary spacing (one ASCII space only where unspaced CJK text meets
 * Latin, digits, or path-like runs). Templates with their own spaces (Latin locales, Korean) stay
 * unchanged, and dynamic values are never re-scanned.
 */
export function installCjkInterpolationSpacing(instance: I18nInstance): void {
  const interpolator = (instance.services as { interpolator?: InterpolatorLike } | undefined)
    ?.interpolator;
  if (!interpolator || wrappedInterpolators.has(interpolator)) {
    return;
  }
  wrappedInterpolators.add(interpolator);

  const rawInterpolate = interpolator.interpolate.bind(interpolator);
  interpolator.interpolate = (str, data, lng, options) => {
    const prefix = interpolator.options?.interpolation?.prefix ?? "{{";
    const suffix = interpolator.options?.interpolation?.suffix ?? "}}";
    if (typeof str !== "string" || prefix !== "{{" || suffix !== "}}" || !str.includes("{{")) {
      return rawInterpolate(str, data, lng, options);
    }
    if (!mayContainCjk(str)) {
      const resolved = rawInterpolate(str, data, lng, options);
      if (!mayContainCjk(resolved)) {
        return resolved;
      }
    }
    return interpolateWithCjkSpacing(
      str,
      (_expression, rawToken) => {
        const resolved = rawInterpolate(rawToken, data, lng, options);
        return resolved === rawToken ? undefined : resolved;
      },
      INTERPOLATION_PLACEHOLDER_PATTERN,
    );
  };
}

export const cjkSpacingPlugin: ThirdPartyModule = {
  type: "3rdParty",
  init(instance) {
    installCjkInterpolationSpacing(instance);
  },
};
