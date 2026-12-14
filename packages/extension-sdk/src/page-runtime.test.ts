import assert from "node:assert/strict";
import { test } from "vitest";

import type {
  SpiritDesktopPageApi,
  SpiritDesktopTabPageApi,
  SpiritDesktopViewPageApi,
  SpiritDesktopWebViewsPageApi,
} from "./contracts.js";
import {
  createPageI18n,
  getSpiritBridge,
  getSpiritTabBridge,
  getSpiritViewBridge,
  resolvePageDirection,
  subscribePageContext,
  type PageI18nInstance,
} from "./page-runtime.js";

test("getSpiritBridge, getSpiritViewBridge, and getSpiritTabBridge resolve bridges and throw when missing", () => {
  assert.throws(() => getSpiritBridge({}), /window\.spirit.*not available/);
  assert.throws(() => getSpiritBridge({ spirit: null }), /window\.spirit.*not available/);
  assert.throws(() => getSpiritBridge(null), /window\.spirit.*not available/);

  const page = {} as SpiritDesktopPageApi;
  const view = {} as SpiritDesktopViewPageApi;
  const tab = {} as SpiritDesktopTabPageApi;
  const webViews = {} as SpiritDesktopWebViewsPageApi;

  const baseTarget = { spirit: { page } };
  assert.equal(getSpiritBridge(baseTarget), baseTarget.spirit);
  assert.throws(() => getSpiritViewBridge(baseTarget), /window\.spirit\.view.*not available/);
  assert.throws(() => getSpiritTabBridge(baseTarget), /window\.spirit\.tab.*not available/);

  const viewTarget = { spirit: { page, view } };
  assert.equal(getSpiritViewBridge(viewTarget), view);

  const tabOnlyTarget = { spirit: { page, tab } };
  assert.deepEqual(getSpiritTabBridge(tabOnlyTarget), { tab });

  const tabWithWebViewsTarget = { spirit: { page, tab, webViews } };
  assert.deepEqual(getSpiritTabBridge(tabWithWebViewsTarget), { tab, webViews });
});

test("createPageI18n registers plugins, initializes options, and returns the typed instance", async () => {
  const usedPlugins: unknown[] = [];
  let initOptions: unknown;
  interface FakeI18n extends PageI18nInstance {
    customTag: string;
  }
  const instance: FakeI18n = {
    language: "en-US",
    customTag: "demo-i18n",
    use(plugin: unknown) {
      usedPlugins.push(plugin);
      return this;
    },
    async init(options) {
      initOptions = options;
      this.language = options.lng;
    },
    async changeLanguage(lng: string) {
      this.language = lng;
    },
  };

  const pluginA = { type: "postProcessor", name: "spacing" };
  const pluginB = { type: "3rdParty", init() {} };
  const resources = {
    "en-US": { translation: { greeting: "Hello" } },
    "ja-JP": { translation: { greeting: "こんにちは" } },
  };

  const created = await createPageI18n({
    instance,
    resources,
    locale: "ja-JP",
    plugins: [pluginA, pluginB],
  });

  assert.equal(created, instance);
  assert.equal(created.customTag, "demo-i18n");
  assert.deepEqual(usedPlugins, [pluginA, pluginB]);
  assert.deepEqual(initOptions, {
    resources,
    lng: "ja-JP",
    fallbackLng: "en-US",
    interpolation: { escapeValue: false },
  });

  await createPageI18n({
    instance,
    resources,
    locale: "fr-FR",
    fallbackLocale: "de-DE",
  });
  assert.deepEqual(initOptions, {
    resources,
    lng: "fr-FR",
    fallbackLng: "de-DE",
    interpolation: { escapeValue: false },
  });
});

test("subscribePageContext skips flush during initial registration and flushes subsequent updates", () => {
  type Context = { locale: string; count: number };
  let listener: ((context: Context) => void) | undefined;
  let unsubscribed = false;
  const api = {
    onContextChange(fn: (context: Context) => void) {
      listener = fn;
      // Simulate synchronous delivery of initial context during registration.
      fn({ locale: "en-US", count: 1 });
      return () => {
        unsubscribed = true;
      };
    },
  };

  const changedLanguages: string[] = [];
  const i18n = {
    language: "en-US",
    async changeLanguage(lng: string) {
      changedLanguages.push(lng);
      this.language = lng;
    },
  };

  const received: Context[] = [];
  let flushCalls = 0;
  const unsubscribe = subscribePageContext(
    api,
    i18n,
    (context) => {
      received.push(context);
    },
    {
      flush(callback) {
        flushCalls += 1;
        callback();
      },
    },
  );

  assert.equal(flushCalls, 0);
  assert.deepEqual(received, [{ locale: "en-US", count: 1 }]);
  assert.deepEqual(changedLanguages, []);

  listener!({ locale: "ja-JP", count: 2 });
  assert.equal(flushCalls, 1);
  assert.deepEqual(received, [
    { locale: "en-US", count: 1 },
    { locale: "ja-JP", count: 2 },
  ]);
  assert.deepEqual(changedLanguages, ["ja-JP"]);

  // Same locale does not trigger changeLanguage again.
  listener!({ locale: "ja-JP", count: 3 });
  assert.equal(flushCalls, 2);
  assert.deepEqual(changedLanguages, ["ja-JP"]);

  unsubscribe();
  assert.equal(unsubscribed, true);
});

test("subscribePageContext propagates errors from onContext without invoking onContext twice", () => {
  type Context = { locale: string };
  let listener: ((context: Context) => void) | undefined;
  const api = {
    onContextChange(fn: (context: Context) => void) {
      listener = fn;
      return () => {};
    },
  };
  const i18n = {
    language: "en-US",
    async changeLanguage() {},
  };

  let invocations = 0;
  subscribePageContext(
    api,
    i18n,
    () => {
      invocations += 1;
      throw new Error("render failed");
    },
    {
      flush(callback) {
        callback();
      },
    },
  );

  assert.throws(() => listener!({ locale: "en-US" }), /render failed/);
  assert.equal(invocations, 1);
});

test("resolvePageDirection handles explicit dir overrides, RTL language/script subtags, and LTR fallbacks", () => {
  assert.equal(resolvePageDirection("ar"), "rtl");
  assert.equal(resolvePageDirection("ar-SA"), "rtl");
  assert.equal(resolvePageDirection("he-IL"), "rtl");
  assert.equal(resolvePageDirection("fa-IR"), "rtl");
  assert.equal(resolvePageDirection("ur-PK"), "rtl");
  assert.equal(resolvePageDirection("az-Arab"), "rtl");
  assert.equal(resolvePageDirection("ar-Latn"), "ltr");
  assert.equal(resolvePageDirection("en-US"), "ltr");
  assert.equal(resolvePageDirection("en-u-ca-arab"), "ltr");
  assert.equal(resolvePageDirection(undefined), "ltr");
  assert.equal(resolvePageDirection("en-US", "rtl"), "rtl");
  assert.equal(resolvePageDirection("ar", "ltr"), "ltr");
});

test("createPageI18n and subscribePageContext sync documentElement.lang and documentElement.dir when document exists", async () => {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const mockDocumentElement = { lang: "", dir: "" };
  (globalThis as { document?: unknown }).document = { documentElement: mockDocumentElement };
  try {
    const i18n: PageI18nInstance = {
      language: "en-US",
      use() {
        return this;
      },
      async init(options) {
        this.language = options.lng;
      },
      async changeLanguage(lng: string) {
        this.language = lng;
      },
    };

    await createPageI18n({
      instance: i18n,
      resources: { "en-US": { translation: {} }, ar: { translation: {} } },
      locale: "ar-SA",
    });
    assert.equal(mockDocumentElement.lang, "ar-SA");
    assert.equal(mockDocumentElement.dir, "rtl");

    type Context = { locale: string; dir?: "ltr" | "rtl" };
    let listener: ((context: Context) => void) | undefined;
    subscribePageContext(
      {
        onContextChange(fn: (context: Context) => void) {
          listener = fn;
          fn({ locale: "en-US" });
          return () => {};
        },
      },
      i18n,
      () => {},
    );
    assert.equal(mockDocumentElement.lang, "en-US");
    assert.equal(mockDocumentElement.dir, "ltr");

    listener!({ locale: "fa-IR" });
    assert.equal(mockDocumentElement.lang, "fa-IR");
    assert.equal(mockDocumentElement.dir, "rtl");

    listener!({ locale: "en-US", dir: "rtl" });
    assert.equal(mockDocumentElement.lang, "en-US");
    assert.equal(mockDocumentElement.dir, "rtl");
  } finally {
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDocument;
    }
  }
});
