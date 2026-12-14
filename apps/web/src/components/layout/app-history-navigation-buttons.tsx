import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useTranslation } from "react-i18next";

import {
  HistoryBackShortcutKbd,
  HistoryForwardShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { ThreadSidebarToggleButton } from "@/components/layout/thread-sidebar-toggle-button";
import { useAppNavigationHistory } from "@/contexts/app-navigation-history-context";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useDarwinWindowFullscreen } from "@/hooks/useDarwinWindowFullscreen";
import { DESKTOP_CHROME_TOGGLE_ICON_BTN } from "@/lib/desktop-chrome";
import { isDarwinElectronShell } from "@/lib/desktop-shell";
import { Button } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";

export function AppHistoryNavigationButtons({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { canGoBack, canGoForward, goBack, goForward } = useAppNavigationHistory();

  return (
    <div
      data-spirit-surface="history-nav-controls"
      data-no-pane-drag
      className={cn(
        "electron-no-drag inline-flex shrink-0 cursor-default items-center gap-0.5",
        className,
      )}
    >
      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>
          <span className="electron-no-drag inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
              disabled={!canGoBack}
              onClick={() => {
                goBack();
              }}
              aria-label={t("app.goBack")}
            >
              <ChevronLeft className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" sideOffset={4}>
          {t("app.goBack")} <HistoryBackShortcutKbd />
        </TooltipContent>
      </Tooltip>

      <Tooltip delayDuration={300} disableHoverableContent>
        <TooltipTrigger asChild>
          <span className="electron-no-drag inline-flex">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_CHROME_TOGGLE_ICON_BTN}
              disabled={!canGoForward}
              onClick={() => {
                goForward();
              }}
              aria-label={t("app.goForward")}
            >
              <ChevronRight className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" sideOffset={4}>
          {t("app.goForward")} <HistoryForwardShortcutKbd />
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * macOS windowed Electron: mounts the top-left pinned chrome cluster (sidebar toggle followed by
 * back/forward controls) once at the main-frame level before the sidebar so:
 * - keyboard Tab order follows visual order (Sidebar Toggle → Go Back → Go Forward → Sidebar), and
 * - the back/forward pair glides smoothly between the expanded sidebar's right edge and next to
 *   the sidebar toggle button on collapse/expand without remounting across surface switches.
 */
export function DarwinPinnedTopChrome() {
  const { open: threadSidebarOpen } = useThreadSidebarChrome();
  const darwinElectron = isDarwinElectronShell();
  const darwinFullScreen = useDarwinWindowFullscreen(darwinElectron);
  if (!darwinElectron || darwinFullScreen) {
    return null;
  }

  return (
    <>
      <div data-darwin-pinned-sidebar-toggle>
        <ThreadSidebarToggleButton />
      </div>
      <div
        data-darwin-pinned-nav-controls
        data-thread-sidebar-open={threadSidebarOpen ? "true" : "false"}
      >
        <AppHistoryNavigationButtons />
      </div>
    </>
  );
}
