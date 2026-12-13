import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import i18next from "i18next";
import {
  createPageI18n,
  getSpiritViewBridge,
  subscribePageContext,
} from "@spiritagent/extension-sdk";
import type { OAuthAuthorizationState } from "@spiritagent/oauth/ui";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../locales.js";
import { VercelAuthorizationView } from "./components/vercel-authorization-view.js";
import "./style.css";

async function start() {
  const view = getSpiritViewBridge();
  const initial = await view.ready();
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: initial.locale,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
  function App() {
    const [state, setState] = useState(initial.params as OAuthAuthorizationState);
    useEffect(
      () =>
        subscribePageContext(
          view,
          i18n,
          (context) => {
            setState(context.params as OAuthAuthorizationState);
          },
          { flush: flushSync },
        ),
      [],
    );
    useEffect(() => view.mounted(), []);
    return (
      <I18nextProvider i18n={i18n}>
        <VercelAuthorizationView
          state={state}
          close={view.close}
          openExternal={view.openExternal}
        />
      </I18nextProvider>
    );
  }
  createRoot(document.getElementById("root")!, {
    onUncaughtError: (error) => view.fail(error),
  }).render(<App />);
}
void start();
