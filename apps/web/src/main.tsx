// Must be the first import: self-installs uncaught-error reporting so that even
// errors thrown by the import side effects below reach the main-process crash log.
import "./lib/renderer-error-reporting";
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { Direction } from "radix-ui";

import { ensureInitialLocaleLoaded, getLocaleDirection, getStoredLanguage } from "./lib/i18n";
import { FALLBACK_LANGUAGE } from "@spiritagent/i18n/ui-locale";
import App from "./App";
import { RendererErrorBoundary } from "./components/renderer-error-boundary";
import { installMacControlEnterActivationGuard } from "@spiritagent/ui/context-menu";
import { DialogLabelsProvider } from "@spiritagent/ui/dialog";
import { UiPortalProvider } from "@spiritagent/ui/portal";
import { installScrollHoverKeepalive } from "@spiritagent/ui/scroll-hover-keepalive";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import {
  ModelPickerLabelsProvider,
  ModelPickerRuntimeProvider,
} from "@spiritagent/ui/model-picker";
import { desktopModelPickerRuntime } from "@/lib/model-picker-runtime";
import { desktopModelPickerLabels } from "@/lib/ui-labels";
import { useTranslation } from "react-i18next";
import { AppearanceProvider } from "./hooks/useAppearance";
import {
  applyClickablePointerCursorToDocument,
  getStoredClickablePointerCursor,
} from "./lib/clickable-pointer-cursor";
import { applyDesktopNativeChromeToDocument } from "./lib/desktop-shell";
import { applyFontToDocument, getStoredFont } from "./lib/font";
import { applyFontSmoothingToDocument, getStoredFontSmoothing } from "./lib/font-smoothing";
import {
  applyReduceMotionToDocument,
  getStoredReduceMotion,
  startReduceMotionSystemListener,
} from "./lib/reduce-motion";
import { applyAppearanceToDocument, getStoredAppearance } from "./lib/appearance";
import { installDocumentDropNavigationGuard } from "./lib/prevent-document-drop-navigation";
import { getUiLayoutPortalContainer } from "./lib/ui-layout-scale";
import "katex/dist/katex.min.css";
import "streamdown/styles.css";
import "./styles.css";

// Apply stored appearance preferences before first paint, so portaled overlays match the root styles
if (typeof document !== "undefined") {
  applyAppearanceToDocument(getStoredAppearance());
  applyDesktopNativeChromeToDocument();
  applyFontToDocument(getStoredFont());
  applyFontSmoothingToDocument(getStoredFontSmoothing());
  applyClickablePointerCursorToDocument(getStoredClickablePointerCursor());
  applyReduceMotionToDocument(getStoredReduceMotion());
  startReduceMotionSystemListener();
  installScrollHoverKeepalive();
  installMacControlEnterActivationGuard();
  if (typeof window !== "undefined") {
    installDocumentDropNavigationGuard(window);
  }
}

const rootElement = document.getElementById("app");

if (!rootElement) {
  throw new Error("Desktop root element #app was not found.");
}

function WorkbenchRoot() {
  const { t, i18n } = useTranslation();
  const direction = getLocaleDirection(i18n.resolvedLanguage ?? i18n.language);
  const modelPickerLabels = useMemo(() => desktopModelPickerLabels(t), [t]);
  const dialogLabels = useMemo(() => ({ close: t("common.close") }), [t]);

  return (
    <StrictMode>
      <Direction.DirectionProvider dir={direction}>
        <AppearanceProvider>
          <ModelPickerRuntimeProvider value={desktopModelPickerRuntime}>
            <ModelPickerLabelsProvider value={modelPickerLabels}>
              <DialogLabelsProvider value={dialogLabels}>
                <UiPortalProvider getContainer={getUiLayoutPortalContainer}>
                  <Toaster
                    dir={direction}
                    position={direction === "rtl" ? "bottom-left" : "bottom-right"}
                  />
                  <TooltipProvider
                    delayDuration={300}
                    getPortalContainer={getUiLayoutPortalContainer}
                  >
                    <WorkspaceToolsChromeProvider>
                      <App />
                    </WorkspaceToolsChromeProvider>
                  </TooltipProvider>
                </UiPortalProvider>
              </DialogLabelsProvider>
            </ModelPickerLabelsProvider>
          </ModelPickerRuntimeProvider>
        </AppearanceProvider>
      </Direction.DirectionProvider>
    </StrictMode>
  );
}

function renderApp() {
  createRoot(rootElement!).render(
    <RendererErrorBoundary>
      <WorkbenchRoot />
    </RendererErrorBoundary>,
  );
}

if (getStoredLanguage() === FALLBACK_LANGUAGE) {
  renderApp();
} else {
  void ensureInitialLocaleLoaded()
    .catch((error: unknown) => {
      console.error("[i18n] Failed to load initial locale:", error);
    })
    .then(renderApp);
}
