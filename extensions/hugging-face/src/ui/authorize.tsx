import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { DirectionProvider } from "@spiritagent/ui/direction";
import i18next from "i18next";
import {
  createPageI18n,
  getSpiritViewBridge,
  resolvePageDirection,
  subscribePageContext,
} from "@spiritagent/extension-sdk";
import type { OAuthAuthorizationState } from "@spiritagent/oauth/ui";
import { cjkSpacingPlugin, FALLBACK_LANGUAGE } from "@spiritagent/i18n";
import { resources } from "../locales.js";
import { HuggingFaceAuthorizationView } from "./components/hugging-face-authorization-view.js";
import "./style.css";

async function start() {
  const view = getSpiritViewBridge();
  const initial = await view.ready();
  const i18n = await createPageI18n({
    instance: i18next.createInstance(),
    resources,
    locale: initial.locale,
    dir: initial.dir,
    fallbackLocale: FALLBACK_LANGUAGE,
    plugins: [cjkSpacingPlugin],
  });
  function App() {
    const [state, setState] = useState(initial.params as OAuthAuthorizationState);
    const [dir, setDir] = useState<"ltr" | "rtl">(() =>
      resolvePageDirection(initial.locale, initial.dir),
    );
    useEffect(
      () =>
        subscribePageContext(
          view,
          i18n,
          (context) => {
            setState(context.params as OAuthAuthorizationState);
            setDir(resolvePageDirection(context.locale, context.dir));
          },
          { flush: flushSync },
        ),
      [],
    );
    useEffect(() => view.mounted(), []);
    return (
      <DirectionProvider dir={dir}>
        <I18nextProvider i18n={i18n}>
          <HuggingFaceAuthorizationView
            state={state}
            close={view.close}
            openExternal={view.openExternal}
          />
        </I18nextProvider>
      </DirectionProvider>
    );
  }
  createRoot(document.getElementById("root")!, {
    onUncaughtError: (error) => view.fail(error),
  }).render(<App />);
}
void start();
