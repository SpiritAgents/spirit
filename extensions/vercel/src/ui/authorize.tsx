import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import type { VercelAuthorizationState } from "../extension.js";
import { bridge, createPageI18n, subscribePageContext } from "./page-runtime.js";
import { VercelAuthorizationView } from "./components/vercel-authorization-view.js";
import "./style.css";

async function start() {
  const view = bridge.view;
  const initial = await view.ready();
  const i18n = await createPageI18n(initial.locale);
  function App() {
    const [state, setState] = useState(initial.params as VercelAuthorizationState);
    useEffect(
      () =>
        subscribePageContext(view, i18n, (context) => {
          setState(context.params as VercelAuthorizationState);
        }),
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
