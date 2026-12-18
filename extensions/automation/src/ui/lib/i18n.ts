import i18next, { type BackendModule } from "i18next";
import { createPageI18n } from "@spiritagent/extension-sdk";
import { cjkSpacingPlugin } from "@spiritagent/i18n/cjk-interpolation";
import { loadLocaleResource } from "@spiritagent/i18n/resources";
import { FALLBACK_LANGUAGE } from "@spiritagent/i18n/ui-locale";
import { resolveLocale, resources } from "../../locales.js";

// The model picker, workspace and approval controls share the workbench's
// vocabulary. Load only the active language and its fallback for those controls.
const sharedLabels: BackendModule = {
  type: "backend",
  init() {},
  read(locale, _namespace, callback) {
    void loadLocaleResource(resolveLocale(locale)).then(
      (labels) => callback(null, labels),
      (error: unknown) => callback(error instanceof Error ? error : String(error), false),
    );
  },
};

export function createAutomationI18n(locale: string, dir?: "ltr" | "rtl") {
  return createPageI18n({
    instance: i18next.createInstance({
      ns: ["translation", "shared"],
      defaultNS: "translation",
      fallbackNS: "shared",
      partialBundledLanguages: true,
      load: "currentOnly",
    }),
    resources: structuredClone(resources),
    locale: resolveLocale(locale),
    dir,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin, sharedLabels],
  });
}
