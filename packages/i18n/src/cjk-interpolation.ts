import type { i18n as I18nInstance, ThirdPartyModule } from "i18next";
import { interpolateWithCjkSpacing } from "@spiritagent/ui/cjk";

const INTERPOLATION_PLACEHOLDER_PATTERN = /\{\{-([^{}]+)\}\}|\{\{([^{}]+)\}\}/gu;

const wrappedInterpolators = new WeakSet<object>();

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

/**
 * i18next 3rd-party plugin that enables automatic CJK-aware interpolation spacing on every
 * `t()` and `<Trans>` call of the instance.
 */
export const cjkSpacingPlugin: ThirdPartyModule = {
  type: "3rdParty",
  init(instance) {
    installCjkInterpolationSpacing(instance);
  },
};
