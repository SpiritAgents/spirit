import i18n, { type BackendModule } from "i18next";
import { flushSync } from "react-dom";
import { initReactI18next } from "react-i18next";
import { product } from "@spiritagent/product";

import { cjkSpacingPlugin } from "@spiritagent/i18n/cjk-interpolation";
import { defaultResources, loadLocaleResource } from "@spiritagent/i18n/resources";
import {
  FALLBACK_LANGUAGE,
  getLocaleDirection,
  isLanguagePreference,
  isValidLanguage,
  resolveUiLocalePreference,
  SYSTEM_LANGUAGE,
  type LanguagePreference,
  type TextDirection,
  type ValidLanguage,
} from "@spiritagent/i18n/ui-locale";
import { flushDesktopRendererStorage } from "./desktop-renderer-storage";
import { applyFontToDocument, getStoredFont } from "./font";
import { readStorageItem, writeStorageItem } from "./safe-storage";

export {
  getLocaleDirection,
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  SYSTEM_LANGUAGE,
  isLanguagePreference,
  type TextDirection,
} from "@spiritagent/i18n/ui-locale";

export const LANGUAGE_STORAGE_KEY = "spirit-desktop-language" as const;
export const RESOLVED_LANGUAGE_STORAGE_KEY = "spirit-desktop-resolved-language" as const;

export type LocaleSwitchPrepareResult = {
  /** Synchronous state commit executed inside the same React `flushSync` batch as `i18n.changeLanguage`. */
  commit?: () => void;
  /** Optional cleanup invoked if this prepared switch is superseded before commit. */
  cancel?: () => void;
};

export type LocaleSwitchParticipant = {
  prepare(
    locale: ValidLanguage,
    preference: LanguagePreference,
  ): Promise<LocaleSwitchPrepareResult | void>;
};

export type LocaleFrameSyncListener = (locale: ValidLanguage) => void;
export type LanguagePreferenceListener = (preference: LanguagePreference) => void;

const switchParticipants = new Set<LocaleSwitchParticipant>();
const frameSyncListeners = new Set<LocaleFrameSyncListener>();
const preferenceListeners = new Set<LanguagePreferenceListener>();
let switchGeneration = 0;

export function registerLocaleSwitchParticipant(participant: LocaleSwitchParticipant): () => void {
  switchParticipants.add(participant);
  return () => {
    switchParticipants.delete(participant);
  };
}

/**
 * Register a mounted iframe surface (extension tab, extension view, MCP app) so the locale
 * coordinator posts the next locale at the start of the exact compositor frame in which host
 * React state commits.
 */
export function registerLocaleFrameSync(listener: LocaleFrameSyncListener): () => void {
  frameSyncListeners.add(listener);
  return () => {
    frameSyncListeners.delete(listener);
  };
}

export function subscribeLanguagePreference(listener: LanguagePreferenceListener): () => void {
  preferenceListeners.add(listener);
  return () => {
    preferenceListeners.delete(listener);
  };
}

export function getStoredLanguagePreference(): LanguagePreference {
  const raw = readStorageItem(LANGUAGE_STORAGE_KEY);
  if (raw && isLanguagePreference(raw)) {
    return raw;
  }
  return SYSTEM_LANGUAGE;
}

export function getStoredLanguage(): ValidLanguage {
  return resolveUiLocalePreference(getStoredLanguagePreference());
}

export function setStoredLanguage(lang: string): void {
  writeStorageItem(LANGUAGE_STORAGE_KEY, lang);
  flushDesktopRendererStorage();
}

export function applyDocumentLanguage(
  lang: string,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): TextDirection {
  const dir = getLocaleDirection(lang);
  if (doc) {
    doc.documentElement.lang = lang;
    doc.documentElement.dir = dir;
  }
  return dir;
}

function setDocumentLanguage(lang: ValidLanguage): void {
  applyDocumentLanguage(lang);
  applyFontToDocument(getStoredFont());
  if (readStorageItem(RESOLVED_LANGUAGE_STORAGE_KEY) !== lang) {
    writeStorageItem(RESOLVED_LANGUAGE_STORAGE_KEY, lang);
    flushDesktopRendererStorage();
  }
}

/**
 * Wait until immediately after the current frame paints, so host `flushSync` and iframe
 * `postMessage` delivery share the full budget of the next compositor frame.
 */
function waitForNextFrameStart(): Promise<void> {
  if (typeof requestAnimationFrame !== "function" || typeof MessageChannel !== "function") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
  });
}

function runInAtomicBatch(work: () => void): void {
  if (typeof document === "undefined") {
    work();
    return;
  }
  try {
    flushSync(work);
  } catch {
    // Fallback only if invoked re-entrantly inside an active React render lifecycle.
    work();
  }
}

const lazyLocaleBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    if (!isValidLanguage(language)) {
      callback(null, false);
      return;
    }
    loadLocaleResource(language)
      .then((data) => callback(null, data))
      .catch((error) => callback(error as Error, false));
  },
};

export async function ensureLocaleLoaded(locale: ValidLanguage): Promise<void> {
  if (i18n.hasResourceBundle(locale, "translation")) {
    return;
  }
  const data = await loadLocaleResource(locale);
  if (!i18n.hasResourceBundle(locale, "translation")) {
    i18n.addResourceBundle(locale, "translation", data, true, true);
  }
}

async function coordinateLanguageSwitch(
  preference: LanguagePreference,
  persistPreference: boolean,
): Promise<boolean> {
  const generation = ++switchGeneration;
  const resolved = resolveUiLocalePreference(preference);
  const currentResolved = i18n.resolvedLanguage ?? i18n.language;
  const localeChanging = currentResolved !== resolved;

  const prepared: LocaleSwitchPrepareResult[] = [];
  if (localeChanging) {
    let localeLoadError: unknown = null;
    const [, settled] = await Promise.all([
      ensureLocaleLoaded(resolved).catch((error: unknown) => {
        localeLoadError = error;
      }),
      switchParticipants.size > 0
        ? Promise.all(
            [...switchParticipants].map(async (participant) => {
              try {
                return await participant.prepare(resolved, preference);
              } catch {
                return undefined;
              }
            }),
          )
        : Promise.resolve([]),
    ]);
    for (const item of settled) {
      if (item) {
        prepared.push(item);
      }
    }
    if (localeLoadError !== null) {
      console.error(`[i18n] Failed to load locale "${resolved}":`, localeLoadError);
      for (const item of prepared) {
        item.cancel?.();
      }
      return false;
    }
  }

  if (generation !== switchGeneration) {
    for (const item of prepared) {
      item.cancel?.();
    }
    return false;
  }

  // When mounted iframes participate, align commit to the fresh post-paint frame start so
  // both parent DOM mutations and iframe postMessage commits land in the same BeginMainFrame.
  if (localeChanging && frameSyncListeners.size > 0) {
    await waitForNextFrameStart();
    if (generation !== switchGeneration) {
      for (const item of prepared) {
        item.cancel?.();
      }
      return false;
    }
    for (const listener of frameSyncListeners) {
      try {
        listener(resolved);
      } catch {
        // ignore isolated iframe bridge errors
      }
    }
  }

  runInAtomicBatch(() => {
    if (persistPreference) {
      setStoredLanguage(preference);
    }
    setDocumentLanguage(resolved);
    if (localeChanging) {
      // Bundled resources resolve synchronously in i18next, emitting `languageChanged` inside this
      // flushSync so app copy, extension snapshots, and provider schemas commit in one frame.
      void i18n.changeLanguage(resolved);
    }
    for (const item of prepared) {
      item.commit?.();
    }
    if (persistPreference) {
      for (const listener of preferenceListeners) {
        listener(preference);
      }
    }
  });

  return true;
}

export async function changeLanguage(lang: string): Promise<boolean> {
  if (!isLanguagePreference(lang)) {
    return false;
  }
  return coordinateLanguageSwitch(lang, true);
}

const initialLanguage = getStoredLanguage();
setDocumentLanguage(initialLanguage);

const initialInitPromise = i18n
  .use(lazyLocaleBackend)
  .use(initReactI18next)
  .use(cjkSpacingPlugin)
  .init({
    resources: defaultResources,
    partialBundledLanguages: true,
    lng: initialLanguage,
    fallbackLng: FALLBACK_LANGUAGE,
    interpolation: {
      escapeValue: false,
      defaultVariables: { product },
    },
  });

export function ensureInitialLocaleLoaded(): Promise<void> {
  if (i18n.hasResourceBundle(initialLanguage, "translation")) {
    return Promise.resolve();
  }
  return initialInitPromise.then(() => ensureLocaleLoaded(initialLanguage));
}

if (import.meta.hot) {
  import.meta.hot.on(
    "spirit:i18n-locale",
    ({ locale, translation }: { locale: string; translation: Record<string, unknown> }) => {
      if (!isValidLanguage(locale)) return;
      i18n.removeResourceBundle(locale, "translation");
      i18n.addResourceBundle(locale, "translation", translation);
      i18n.emit("languageChanged", i18n.language);
    },
  );
}

if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (getStoredLanguagePreference() === SYSTEM_LANGUAGE) {
      void coordinateLanguageSwitch(SYSTEM_LANGUAGE, false);
    }
  });
}

export default i18n;
