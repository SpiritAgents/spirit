import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createPageI18n,
  deriveOAuthAuthorizationViewModel,
  getSpiritBridge,
  getSpiritTabBridge,
  getSpiritViewBridge,
  subscribePageContext,
  type PageI18nInstance,
  type SpiritDesktopPageApi,
  type SpiritDesktopTabPageApi,
  type SpiritDesktopViewPageApi,
  type SpiritDesktopWebViewsPageApi,
} from "./desktop-ui.js";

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

test("deriveOAuthAuthorizationViewModel maps all authorization phases and error overrides", () => {
  assert.deepEqual(deriveOAuthAuthorizationViewModel({ phase: "loading" }), {
    phase: "loading",
    canDisconnect: false,
  });

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
    }),
    {
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
      canDisconnect: false,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel(
      {
        phase: "waiting",
        authorizationUrl: "https://auth.example.test/authorize",
      },
      "Failed to launch browser.",
    ),
    {
      phase: "waiting",
      authorizationUrl: "https://auth.example.test/authorize",
      errorMessage: "Failed to launch browser.",
      canDisconnect: false,
    },
  );

  assert.deepEqual(deriveOAuthAuthorizationViewModel({ phase: "connected" }), {
    phase: "connected",
    canDisconnect: true,
  });

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({ phase: "connected", accountLabel: "demo-user" }),
    {
      phase: "connected",
      accountLabel: "demo-user",
      canDisconnect: true,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel(
      { phase: "error", message: "Authorization denied." },
      "Ignored secondary error.",
    ),
    {
      phase: "error",
      errorMessage: "Authorization denied.",
      canDisconnect: false,
    },
  );

  assert.deepEqual(
    deriveOAuthAuthorizationViewModel({
      phase: "error",
      message: "Stored credentials invalid.",
      canDisconnect: true,
    }),
    {
      phase: "error",
      errorMessage: "Stored credentials invalid.",
      canDisconnect: true,
    },
  );
});
