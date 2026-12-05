import i18n from "i18next";
import { flushSync } from "react-dom";
import { initReactI18next } from "react-i18next";
import { product } from "@spiritagent/product";

import { cjkSpacingPlugin } from "@spiritagent/i18n/cjk-interpolation";
import { resources } from "@spiritagent/i18n/resources";
import {
  FALLBACK_LANGUAGE,
  isLanguagePreference,
  isValidLanguage,
  resolveUiLocalePreference,
  SYSTEM_LANGUAGE,
  type LanguagePreference,
  type ValidLanguage,
} from "@spiritagent/i18n/ui-locale";
import { flushDesktopRendererStorage } from "./desktop-renderer-storage";

export {
  FALLBACK_LANGUAGE,
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  SYSTEM_LANGUAGE,
  VALID_LANGUAGES,
  detectSystemLanguage,
  isLanguagePreference,
  isValidLanguage,
  resolveUiLocalePreference,
} from "@spiritagent/i18n/ui-locale";
export type { LanguagePreference, ValidLanguage } from "@spiritagent/i18n/ui-locale";

export const LANGUAGE_STORAGE_KEY = "spirit-desktop-language" as const;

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
  if (typeof localStorage === "undefined") {
    return SYSTEM_LANGUAGE;
  }
  const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  if (raw && isLanguagePreference(raw)) {
    return raw;
  }
  return SYSTEM_LANGUAGE;
}

export function getStoredLanguage(): ValidLanguage {
  return resolveUiLocalePreference(getStoredLanguagePreference());
}

export function setStoredLanguage(lang: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  flushDesktopRendererStorage();
}

function setDocumentLanguage(lang: ValidLanguage): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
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

async function coordinateLanguageSwitch(
  preference: LanguagePreference,
  persistPreference: boolean,
): Promise<boolean> {
  const generation = ++switchGeneration;
  const resolved = resolveUiLocalePreference(preference);
  const currentResolved = i18n.resolvedLanguage ?? i18n.language;
  const localeChanging = currentResolved !== resolved;

  const prepared: LocaleSwitchPrepareResult[] = [];
  if (localeChanging && switchParticipants.size > 0) {
    const settled = await Promise.all(
      [...switchParticipants].map(async (participant) => {
        try {
          return await participant.prepare(resolved, preference);
        } catch {
          return undefined;
        }
      }),
    );
    for (const item of settled) {
      if (item) {
        prepared.push(item);
      }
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

i18n
  .use(initReactI18next)
  .use(cjkSpacingPlugin)
  .init({
    resources,
    lng: initialLanguage,
    fallbackLng: FALLBACK_LANGUAGE,
    interpolation: {
      escapeValue: false,
      defaultVariables: { product },
    },
  });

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
