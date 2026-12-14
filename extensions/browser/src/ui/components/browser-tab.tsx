import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@spiritagent/ui/cn";
import { resizeCursor } from "@spiritagent/ui/resize-cursor";
import {
  resolvePageDirection,
  type SpiritDesktopTabPageApi,
  type SpiritDesktopTabPageContext,
  type SpiritDesktopWebViewPageApi,
  type SpiritDesktopWebViewsPageApi,
} from "@spiritagent/extension-sdk";
import { useBrowserNavigation } from "../hooks/use-browser-navigation.js";
import { DEVTOOLS_MIN_WIDTH_PX, useDevtoolsPanel } from "../hooks/use-devtools-panel.js";
import { useElementPicker } from "../hooks/use-element-picker.js";
import { useWebViewLifecycle } from "../hooks/use-webview-lifecycle.js";
import { BrowserErrorBanner } from "./browser-error-banner.js";
import { BrowserNewTabPage } from "./browser-new-tab.js";
import { BrowserToolbar } from "./browser-toolbar.js";

export function BrowserTab({
  context,
  initialDevtoolsWidth,
  page,
  webViews,
}: {
  context: SpiritDesktopTabPageContext;
  initialDevtoolsWidth?: number;
  page: SpiritDesktopTabPageApi;
  webViews: SpiritDesktopWebViewsPageApi;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageSlotRef = useRef<HTMLDivElement | null>(null);
  const pageRegionRef = useRef<HTMLDivElement | null>(null);
  const devtoolsRegionRef = useRef<HTMLDivElement | null>(null);
  const webViewRef = useRef<SpiritDesktopWebViewPageApi | null>(null);

  const navigation = useBrowserNavigation({ context, page, webViewRef });

  const { webViewReady } = useWebViewLifecycle({
    instanceId: context.instanceId,
    hasPage: !navigation.showNewTab,
    browserUrl: navigation.browserUrl,
    latestBrowserUrlRef: navigation.latestBrowserUrlRef,
    pageRegionRef,
    webViewRef,
    page,
    webViews,
    onState: navigation.applyWebViewState,
    onError: navigation.reportNavigationError,
  });

  const pageDir = resolvePageDirection(context.locale, context.dir);
  const devtools = useDevtoolsPanel({
    initialDevtoolsWidth,
    dir: pageDir,
    showNewTab: navigation.showNewTab,
    visible: context.visible,
    webViewReady,
    page,
    webViewRef,
    pageSlotRef,
    devtoolsRegionRef,
  });

  const picker = useElementPicker({
    webViewRef,
    page,
    showNewTab: navigation.showNewTab,
    webViewReady,
    visible: context.visible,
    pageUrl: navigation.currentPageUrl || navigation.browserUrl || "",
    navigationToken: navigation.navigationToken,
  });

  const useTranslucency = context.theme.useTranslucency === true;

  return (
    <div ref={rootRef} className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <BrowserToolbar
        showNewTab={navigation.showNewTab}
        canGoForward={navigation.canGoForward}
        hasLastVisitedUrl={Boolean(navigation.lastVisitedUrl)}
        addressDraft={navigation.addressDraft}
        isPickerActive={picker.isPickerActive}
        onGoBack={navigation.handleGoBack}
        onGoForward={navigation.handleGoForward}
        onReload={navigation.handleReload}
        onAddressDraftChange={navigation.setAddressDraft}
        onSubmitAddress={navigation.submitAddress}
        onTogglePicker={picker.togglePicker}
      />

      {navigation.navigationError ? (
        <BrowserErrorBanner
          message={navigation.navigationError}
          onDismiss={navigation.dismissNavigationError}
        />
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {navigation.showNewTab ? (
          <BrowserNewTabPage page={page} onNavigate={navigation.navigateTo} />
        ) : (
          <div
            ref={pageSlotRef}
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
              useTranslucency ? "bg-background/80" : "bg-background",
              picker.isPickerActive && "cursor-crosshair",
            )}
          >
            <div ref={pageRegionRef} className="min-h-0 min-w-0 flex-1" />
            {devtools.devtoolsOpen ? (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("ui.resizeDevtoolsWidth")}
                  className={cn(
                    "group relative z-20 w-1 shrink-0 touch-none select-none",
                    "before:absolute before:inset-y-0 before:-start-1 before:w-3 before:content-['']",
                  )}
                  style={{
                    cursor: resizeCursor(
                      devtools.devtoolsWidthPx,
                      DEVTOOLS_MIN_WIDTH_PX,
                      devtools.maxDevtoolsWidthPx,
                      devtools.resizeGrowDirection,
                    ),
                  }}
                  onPointerDown={devtools.onResizePointerDown}
                  onPointerMove={devtools.onResizePointerMove}
                  onPointerUp={devtools.onResizePointerEnd}
                  onPointerCancel={devtools.onResizePointerEnd}
                >
                  <div
                    className="pointer-events-none absolute inset-y-0 end-0 w-px bg-border/40 transition-colors group-hover:bg-border/55"
                    aria-hidden
                  />
                </div>
                <div
                  ref={devtoolsRegionRef}
                  className="min-h-0 shrink-0"
                  style={{ width: devtools.devtoolsWidthPx }}
                />
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
