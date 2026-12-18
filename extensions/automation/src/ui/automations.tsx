import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { getSpiritPageBridge } from "@spiritagent/extension-sdk";
import { AutomationPage } from "./components/automation-page.js";
import { createAutomationI18n } from "./lib/i18n.js";
import "./style.css";

async function start() {
  const page = getSpiritPageBridge();
  const initial = await page.ready();
  const i18n = await createAutomationI18n(initial.locale, initial.dir);
  createRoot(document.getElementById("root")!, {
    onUncaughtError: (error) => page.fail(error),
  }).render(
    <I18nextProvider i18n={i18n}>
      <AutomationPage page={page} initial={initial} />
    </I18nextProvider>,
  );
}

void start().catch((error: unknown) => {
  try {
    getSpiritPageBridge().fail(error);
  } catch {
    console.error("[automation] failed to start page", error);
  }
});
