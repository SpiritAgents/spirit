import {
  DarwinPinnedTopChrome as SharedDarwinPinnedTopChrome,
  HistoryNavigationButtons as SharedHistoryNavigationButtons,
} from "@spiritagent/ui/chrome/history-navigation-buttons";
import { useTranslation } from "react-i18next";

import {
  HistoryBackShortcutKbd,
  HistoryForwardShortcutKbd,
} from "@/components/layout/desktop-shortcut-kbds";
import { ThreadSidebarToggleButton } from "@/components/layout/thread-sidebar-toggle-button";
import { useAppNavigationHistory } from "@/contexts/app-navigation-history-context";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { useDarwinWindowFullscreen } from "@/hooks/useDarwinWindowFullscreen";
import { isDarwinElectronShell } from "@/lib/desktop-shell";

export function AppHistoryNavigationButtons({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { canGoBack, canGoForward, goBack, goForward } = useAppNavigationHistory();

  return (
    <SharedHistoryNavigationButtons
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onGoBack={goBack}
      onGoForward={goForward}
      backAriaLabel={t("app.goBack")}
      forwardAriaLabel={t("app.goForward")}
      backTooltipContent={
        <>
          {t("app.goBack")} <HistoryBackShortcutKbd />
        </>
      }
      forwardTooltipContent={
        <>
          {t("app.goForward")} <HistoryForwardShortcutKbd />
        </>
      }
      className={className}
    />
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
    <SharedDarwinPinnedTopChrome
      threadSidebarOpen={threadSidebarOpen}
      sidebarToggle={<ThreadSidebarToggleButton />}
      navControls={<AppHistoryNavigationButtons />}
    />
  );
}
