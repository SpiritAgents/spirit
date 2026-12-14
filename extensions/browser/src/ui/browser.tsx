import i18next from "i18next";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import {
  createPageI18n,
  getSpiritTabBridge,
  subscribePageContext,
  type SpiritDesktopTabPageContext,
} from "@spiritagent/extension-sdk";
import { resources } from "../locales.js";
import { BrowserTab } from "./components/browser-tab.js";
import { warnBrowserError } from "./lib/browser-errors.js";
import "./style.css";

async function start() {
  const { tab: page, webViews } = getSpiritTabBridge();
  if (!webViews) {
    throw new Error("Spirit desktop webViews bridge (window.spirit.webViews) is not available.");
  }
  const resolvedWebViews = webViews;
  const initial = await page.ready();
  const initialLayout = ((await page.request("getLayout").catch((error: unknown) => {
    warnBrowserError("load layout preferences", error);
    return {};
  })) ?? {}) as Record<string, unknown>;
  const initialDevtoolsWidth =
    typeof initialLayout["devtools-width"] === "number"
      ? initialLayout["devtools-width"]
      : undefined;
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: initial.locale,
    dir: initial.dir,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });

  function App() {
    const [context, setContext] = useState<SpiritDesktopTabPageContext>(initial);

    useEffect(() => subscribePageContext(page, i18n, setContext, { flush: flushSync }), []);

    useEffect(() => page.mounted(), []);

    return (
      <I18nextProvider i18n={i18n}>
        <BrowserTab
          context={context}
          initialDevtoolsWidth={initialDevtoolsWidth}
          page={page}
          webViews={resolvedWebViews}
        />
      </I18nextProvider>
    );
  }

  createRoot(document.getElementById("root")!).render(<App />);
}

void start().catch((error: unknown) => {
  try {
    getSpiritTabBridge().tab.fail(error);
  } catch {
    console.error("[browser] failed to start tab:", error);
  }
});
