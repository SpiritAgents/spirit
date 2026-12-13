import type {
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

export function subscribePageContext<TContext extends { locale: string }>(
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
