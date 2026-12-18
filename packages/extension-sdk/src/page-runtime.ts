import type {
  SpiritDesktopSidebarPageApi,
  SpiritDesktopTabPageApi,
  SpiritDesktopViewPageApi,
  SpiritDesktopWebViewsPageApi,
  SpiritDesktopWindowBridge,
} from "./contracts.js";

export function getSpiritBridge<TBridge = SpiritDesktopWindowBridge>(
  target: unknown = globalThis,
): TBridge {
  if (typeof target !== "object" || target === null || !("spirit" in target)) {
    throw new Error("Spirit desktop bridge (window.spirit) is not available.");
  }
  const bridge = (target as { spirit?: unknown }).spirit;
  if (typeof bridge !== "object" || bridge === null) {
    throw new Error("Spirit desktop bridge (window.spirit) is not available.");
  }
  return bridge as TBridge;
}

export function getSpiritPageBridge(target?: unknown): SpiritDesktopSidebarPageApi {
  const { page } = getSpiritBridge<{ page?: SpiritDesktopSidebarPageApi }>(target);
  if (!page || typeof page.navigate !== "function") {
    throw new Error("Spirit sidebar page bridge (window.spirit.page) is not available.");
  }
  return page;
}

export function getSpiritViewBridge(target?: unknown): SpiritDesktopViewPageApi {
  const bridge = getSpiritBridge(target);
  if (!bridge.view) {
    throw new Error("Spirit desktop view bridge (window.spirit.view) is not available.");
  }
  return bridge.view;
}

export function getSpiritTabBridge(target?: unknown): {
  tab: SpiritDesktopTabPageApi;
  webViews?: SpiritDesktopWebViewsPageApi;
} {
  const bridge = getSpiritBridge(target);
  if (!bridge.tab) {
    throw new Error("Spirit desktop tab bridge (window.spirit.tab) is not available.");
  }
  return {
    tab: bridge.tab,
    ...(bridge.webViews ? { webViews: bridge.webViews } : {}),
  };
}

const RTL_LANGUAGE_SUBTAGS = new Set([
  "ar",
  "he",
  "iw",
  "fa",
  "ur",
  "ps",
  "sd",
  "ug",
  "yi",
  "dv",
  "ckb",
  "syr",
  "nqo",
]);
const RTL_SCRIPT_SUBTAGS = new Set(["arab", "hebr", "syrc", "thaa", "nkoo", "adlm"]);

/** Resolves `"ltr"` or `"rtl"` from an explicit `dir` override or a BCP 47 locale tag. */
export function resolvePageDirection(
  locale: string | null | undefined,
  dir?: "ltr" | "rtl",
): "ltr" | "rtl" {
  if (dir === "ltr" || dir === "rtl") {
    return dir;
  }
  if (typeof locale !== "string") {
    return "ltr";
  }
  const normalized = locale.trim().split(/[@.]/u)[0]?.replace(/_/g, "-").toLowerCase();
  if (!normalized) {
    return "ltr";
  }
  const subtags = normalized.split("-");
  const primary = subtags[0];
  if (!primary || !/^[a-z]{2,3}$/u.test(primary)) {
    return "ltr";
  }
  for (let index = 1; index < subtags.length; index += 1) {
    const subtag = subtags[index]!;
    if (subtag.length === 1) {
      break;
    }
    if (/^[a-z]{4}$/u.test(subtag)) {
      return RTL_SCRIPT_SUBTAGS.has(subtag) ? "rtl" : "ltr";
    }
  }
  return RTL_LANGUAGE_SUBTAGS.has(primary) ? "rtl" : "ltr";
}

function applyDocumentDirection(locale: string, dir?: "ltr" | "rtl"): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
    document.documentElement.dir = resolvePageDirection(locale, dir);
  }
}

export type PageI18nResources = Record<string, Record<string, string | Record<string, unknown>>>;

export interface PageI18nInstance {
  language: string;
  use(plugin: unknown): unknown;
  init(options: {
    resources: PageI18nResources;
    lng: string;
    fallbackLng: string;
    interpolation: { escapeValue: boolean };
  }): Promise<unknown>;
  changeLanguage(lng: string): Promise<unknown>;
}

export interface CreatePageI18nOptions<TInstance extends PageI18nInstance = PageI18nInstance> {
  instance: TInstance;
  resources: PageI18nResources;
  locale: string;
  dir?: "ltr" | "rtl";
  fallbackLocale?: string;
  plugins?: readonly unknown[];
}

export async function createPageI18n<TInstance extends PageI18nInstance>(
  options: CreatePageI18nOptions<TInstance>,
): Promise<TInstance> {
  const { instance } = options;
  for (const plugin of options.plugins ?? []) {
    instance.use(plugin);
  }
  applyDocumentDirection(options.locale, options.dir);
  await instance.init({
    resources: options.resources,
    lng: options.locale,
    fallbackLng: options.fallbackLocale ?? "en-US",
    interpolation: { escapeValue: false },
  });
  return instance;
}

export interface SubscribePageContextOptions {
  /** Optional synchronous flush adapter (such as `flushSync` from `react-dom`). */
  flush?: (callback: () => void) => void;
}

export function subscribePageContext<TContext extends { locale: string; dir?: "ltr" | "rtl" }>(
  api: { onContextChange(listener: (context: TContext) => void): () => void },
  i18n: Pick<PageI18nInstance, "language" | "changeLanguage">,
  onContext: (context: TContext) => void,
  options: SubscribePageContextOptions = {},
): () => void {
  let registering = true;
  let unsubscribe: () => void;
  try {
    unsubscribe = api.onContextChange((context) => {
      const apply = () => {
        applyDocumentDirection(context.locale, context.dir);
        onContext(context);
        if (i18n.language !== context.locale) {
          void i18n.changeLanguage(context.locale);
        }
      };
      if (registering || !options.flush) {
        apply();
        return;
      }
      options.flush(apply);
    });
  } finally {
    registering = false;
  }
  return unsubscribe;
}
