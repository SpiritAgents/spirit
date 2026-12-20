import i18n, { type BackendModule, type Resource } from "i18next";
import { product } from "@spiritagent/product";

import { cjkSpacingPlugin } from "./cjk-interpolation.js";
import { defaultResources, loadLocaleResource, type TranslationResource } from "./resources.js";
import {
  detectSystemLanguage,
  FALLBACK_LANGUAGE,
  isValidLanguage,
  type ValidLanguage,
} from "./ui-locale.js";

/**
 * Synchronously loads a single non-fallback locale bundle in Node so host callers on non-English
 * systems get localized copy immediately at import time without eagerly loading all 11 locales or
 * introducing static `node:*` imports into browser Vite graphs.
 */
function loadLocaleResourceSyncInNode(locale: ValidLanguage): TranslationResource | undefined {
  if (typeof process === "undefined" || !process.versions?.node) {
    return undefined;
  }
  const getBuiltinModule = (process as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof getBuiltinModule !== "function") {
    return undefined;
  }
  try {
    const fs = getBuiltinModule("node:fs") as typeof import("node:fs") | undefined;
    const url = getBuiltinModule("node:url") as typeof import("node:url") | undefined;
    if (!fs || !url) {
      return undefined;
    }
    const localeUrl = new URL(`./locales/${locale}.json`, import.meta.url);
    return JSON.parse(fs.readFileSync(url.fileURLToPath(localeUrl), "utf8")) as TranslationResource;
  } catch {
    return undefined;
  }
}

const lazyLocaleBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, namespace, callback) {
    if (namespace !== "translation" || !isValidLanguage(language)) {
      callback(null, false);
      return;
    }
    loadLocaleResource(language)
      .then((data) => callback(null, data))
      .catch((error: unknown) =>
        callback(error instanceof Error ? error : new Error(String(error)), false),
      );
  },
};

const initialLanguage = detectSystemLanguage();
const initialResources: Resource = {
  [FALLBACK_LANGUAGE]: structuredClone(defaultResources[FALLBACK_LANGUAGE]),
};
if (initialLanguage !== FALLBACK_LANGUAGE) {
  const initialBundle = loadLocaleResourceSyncInNode(initialLanguage);
  if (initialBundle) {
    initialResources[initialLanguage] = { translation: initialBundle };
  }
}

const instance = i18n.createInstance();

instance
  .use(lazyLocaleBackend)
  .use(cjkSpacingPlugin)
  .init({
    resources: initialResources,
    partialBundledLanguages: true,
    lng: initialLanguage,
    fallbackLng: FALLBACK_LANGUAGE,
    interpolation: {
      escapeValue: false,
      defaultVariables: { product },
    },
  });

const developmentLocalesDirectory =
  typeof process !== "undefined" && process.versions?.node
    ? process.env.SPIRIT_DEV_I18N_LOCALES_DIR
    : undefined;
if (developmentLocalesDirectory) {
  // This host entry is also imported by a few browser-safe modules. Keep the
  // Node-only watcher out of their Vite module graph; production hosts resolve
  // the compiled helper only when the development directory is explicitly set.
  const developmentLocalesModule = "./development-locales.js";
  void import(/* @vite-ignore */ developmentLocalesModule).then(({ watchDevelopmentLocales }) =>
    watchDevelopmentLocales(instance, developmentLocalesDirectory),
  );
}

export default instance;
