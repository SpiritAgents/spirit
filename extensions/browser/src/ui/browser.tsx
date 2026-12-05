import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import type { SpiritDesktopTabPageContext } from "@spiritagent/extension-toolkit/desktop-ui";
import { BrowserTab } from "./components/browser-tab.js";
import { bridge, createPageI18n, subscribePageContext } from "./page-runtime.js";
import "./style.css";

async function start() {
  const page = bridge.tab;
  const webViews = bridge.webViews;
  const initial = await page.ready();
  const initialLayout = ((await page.request("getLayout").catch(() => ({}))) ?? {}) as Record<
    string,
    unknown
  >;
  const initialDevtoolsWidth =
    typeof initialLayout["devtools-width"] === "number"
      ? initialLayout["devtools-width"]
      : undefined;
  const i18n = await createPageI18n(initial.locale);

  function App() {
    const [context, setContext] = useState<SpiritDesktopTabPageContext>(initial);

    useEffect(() => subscribePageContext(page, i18n, setContext), []);

    useEffect(() => page.mounted(), []);

    return (
      <I18nextProvider i18n={i18n}>
        <BrowserTab
          context={context}
          initialDevtoolsWidth={initialDevtoolsWidth}
          page={page}
          webViews={webViews}
        />
      </I18nextProvider>
    );
  }

  createRoot(document.getElementById("root")!).render(<App />);
}

void start().catch((error) => bridge.tab.fail(error));
