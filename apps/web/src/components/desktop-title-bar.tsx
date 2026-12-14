import { useTranslation } from "react-i18next";
import { useRef } from "react";
import { getElectronShellBridge } from "@/adapters/electron";
import { useEditCommandState } from "@/contexts/edit-command-state-context";
import { useThreadSidebarChrome } from "@/contexts/thread-sidebar-chrome-context";
import { editCommandDisabled, type EditCommand } from "@/lib/edit-command-state";
import { useAppearance } from "@/hooks/useAppearance";
import { useThreadSidebarShellRightInsetPx } from "@/hooks/useThreadSidebarShellRightInsetPx";
import { spiritAgentTitleBarIconSrc } from "@/lib/brand-icon";
import { siteDocsUrl } from "@/lib/docs-links";
import { threadSidebarShellWidth } from "@/lib/desktop-chrome";
import { desktopTranslucencyTitleBarTintClass } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import { isViteDev } from "@/lib/vite-dev";
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from "@spiritagent/ui/menubar";

type DesktopTitleBarProps = {
  /** Native window material (Sidebar / All). */
  useTranslucency: boolean;
  /** All-mode main-content tint; when false with native material on, the trailing title-bar segment is solid. */
  useContentTranslucency?: boolean;
  onNewThread: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onOpenSettings: () => void;
};

type TitleBarZoomMenuProps = {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
};

function titleBarSurfaceClass(useTranslucency: boolean, withBorder: boolean) {
  return cn(
    withBorder && (useTranslucency ? "border-black/5 dark:border-white/10" : "border-border/40"),
    desktopTranslucencyTitleBarTintClass(useTranslucency),
  );
}

/** Transparent glyph fills its canvas, so its painted height is approximately 14px. */
const TITLE_BAR_ICON_PX = 14;

/** Glass glyph height is 156.635 * 2.08 / 512 of the canvas; 24px preserves the old ~15px painted height. */
const TITLE_BAR_ICON_TRANSLUCENCY_PX = 24;

/** Matches the sidebar interactive items' default text color (`text-chrome-label`) */
const TITLE_BAR_MENUBAR_TRIGGER_CLASS = "px-2 py-1 text-[13px] text-chrome-label";

function execWindowAction(action: string): void {
  void getElectronShellBridge()?.executeWindowAction(action);
}

const TITLE_BAR_EDIT_SHORTCUTS: Record<EditCommand, string> = {
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  cut: "Ctrl+X",
  copy: "Ctrl+C",
  paste: "Ctrl+V",
  selectAll: "Ctrl+A",
};

function TitleBarEditMenu() {
  const { t } = useTranslation();
  const { state, dispatch, flush } = useEditCommandState();
  return (
    <MenubarMenu>
      <MenubarTrigger
        className={TITLE_BAR_MENUBAR_TRIGGER_CLASS}
        onPointerDown={() => flush(true)}
        onFocus={() => flush(true)}
      >
        {t("titleBar.edit")}
      </MenubarTrigger>
      <MenubarContent>
        <MenubarItem
          disabled={editCommandDisabled(state, "undo")}
          onSelect={() => dispatch("undo")}
        >
          {t("titleBar.undo")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.undo}</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          disabled={editCommandDisabled(state, "redo")}
          onSelect={() => dispatch("redo")}
        >
          {t("titleBar.redo")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.redo}</MenubarShortcut>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem disabled={editCommandDisabled(state, "cut")} onSelect={() => dispatch("cut")}>
          {t("titleBar.cut")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.cut}</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          disabled={editCommandDisabled(state, "copy")}
          onSelect={() => dispatch("copy")}
        >
          {t("titleBar.copy")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.copy}</MenubarShortcut>
        </MenubarItem>
        <MenubarItem
          disabled={editCommandDisabled(state, "paste")}
          onSelect={() => dispatch("paste")}
        >
          {t("titleBar.paste")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.paste}</MenubarShortcut>
        </MenubarItem>
        <MenubarSeparator />
        <MenubarItem
          disabled={editCommandDisabled(state, "selectAll")}
          onSelect={() => dispatch("selectAll")}
        >
          {t("titleBar.selectAll")}
          <MenubarShortcut>{TITLE_BAR_EDIT_SHORTCUTS.selectAll}</MenubarShortcut>
        </MenubarItem>
      </MenubarContent>
    </MenubarMenu>
  );
}

function TitleBarAppIcon({ useTranslucency }: { useTranslucency: boolean }) {
  const { resolvedDark } = useAppearance();
  const iconSrc = spiritAgentTitleBarIconSrc(resolvedDark, useTranslucency);
  const iconPx = useTranslucency ? TITLE_BAR_ICON_TRANSLUCENCY_PX : TITLE_BAR_ICON_PX;
  return (
    <span
      className="electron-no-drag ms-1 inline-flex shrink-0 items-center justify-center"
      style={{ width: iconPx, height: iconPx }}
    >
      <img
        key={iconSrc}
        src={iconSrc}
        alt=""
        width={iconPx}
        height={iconPx}
        draggable={false}
        className={cn(
          "max-h-full max-w-full object-contain select-none",
          useTranslucency && "rounded-sm",
        )}
      />
    </span>
  );
}

function TitleBarMenuCluster({
  useTranslucency,
  onNewThread,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onOpenSettings,
}: {
  useTranslucency: boolean;
  onNewThread: () => void;
  onOpenSettings: () => void;
} & TitleBarZoomMenuProps) {
  const { t, i18n } = useTranslation();
  const isDevChrome = isViteDev;
  return (
    <div className="electron-no-drag flex shrink-0 items-center gap-1">
      <TitleBarAppIcon useTranslucency={useTranslucency} />
      <Menubar
        className="h-auto border-none bg-transparent p-0 shadow-none"
        aria-label={t("titleBar.appMenu")}
      >
        <MenubarMenu>
          <MenubarTrigger className={TITLE_BAR_MENUBAR_TRIGGER_CLASS}>
            {t("titleBar.file")}
          </MenubarTrigger>
          <MenubarContent>
            <MenubarItem onSelect={onNewThread}>
              {t("titleBar.newThread")}
              <MenubarShortcut>Ctrl+N</MenubarShortcut>
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem onSelect={onOpenSettings}>
              {t("titleBar.settings")}
              <MenubarShortcut>Ctrl+,</MenubarShortcut>
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem onSelect={() => execWindowAction("quit")}>
              {t("titleBar.quit")}
              <MenubarShortcut>Ctrl+Q</MenubarShortcut>
            </MenubarItem>
          </MenubarContent>
        </MenubarMenu>

        <TitleBarEditMenu />

        <MenubarMenu>
          <MenubarTrigger className={TITLE_BAR_MENUBAR_TRIGGER_CLASS}>
            {t("titleBar.view")}
          </MenubarTrigger>
          <MenubarContent>
            {isDevChrome && (
              <>
                <MenubarItem onSelect={() => execWindowAction("reload")}>
                  {t("titleBar.reload")}
                  <MenubarShortcut>Ctrl+R</MenubarShortcut>
                </MenubarItem>
                <MenubarItem onSelect={() => execWindowAction("forceReload")}>
                  {t("titleBar.forceReload")}
                  <MenubarShortcut>Ctrl+Shift+R</MenubarShortcut>
                </MenubarItem>
                <MenubarItem onSelect={() => execWindowAction("toggleDevTools")}>
                  {t("titleBar.devTools")}
                  <MenubarShortcut>F12</MenubarShortcut>
                </MenubarItem>
                <MenubarSeparator />
              </>
            )}
            <MenubarItem onSelect={onZoomIn}>
              {t("titleBar.zoomIn")}
              <MenubarShortcut>Ctrl+=</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onSelect={onZoomOut}>
              {t("titleBar.zoomOut")}
              <MenubarShortcut>Ctrl+-</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onSelect={onZoomReset}>
              {t("titleBar.zoomReset")}
              <MenubarShortcut>Ctrl+0</MenubarShortcut>
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem onSelect={() => execWindowAction("toggleFullscreen")}>
              {t("titleBar.toggleFullscreen")}
              <MenubarShortcut>F11</MenubarShortcut>
            </MenubarItem>
          </MenubarContent>
        </MenubarMenu>

        <MenubarMenu>
          <MenubarTrigger className={TITLE_BAR_MENUBAR_TRIGGER_CLASS}>
            {t("titleBar.window")}
          </MenubarTrigger>
          <MenubarContent>
            <MenubarItem onSelect={() => execWindowAction("minimize")}>
              {t("titleBar.minimize")}
              <MenubarShortcut>Win+↓</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onSelect={() => execWindowAction("maximize")}>
              {t("titleBar.maximize")}
              <MenubarShortcut>Win+↑</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onSelect={() => execWindowAction("close")}>
              {t("titleBar.close")}
              <MenubarShortcut>Alt+F4</MenubarShortcut>
            </MenubarItem>
          </MenubarContent>
        </MenubarMenu>

        <MenubarMenu>
          <MenubarTrigger className={TITLE_BAR_MENUBAR_TRIGGER_CLASS}>
            {t("titleBar.help")}
          </MenubarTrigger>
          <MenubarContent>
            <MenubarItem
              onSelect={() => {
                const url = siteDocsUrl(i18n.language, "");
                const shell = getElectronShellBridge();
                if (shell) {
                  void shell.openUrl(url);
                } else {
                  window.open(url, "_blank", "noopener,noreferrer");
                }
              }}
            >
              {t("titleBar.documentation")}
            </MenubarItem>
            <MenubarItem onSelect={() => execWindowAction("showAbout")}>
              {t("titleBar.about")}
            </MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    </div>
  );
}

/**
 * Windows: custom-drawn title bar (LOGO + menu text); window controls are still drawn by
 * `titleBarOverlay`.
 */
export function DesktopTitleBar({
  useTranslucency,
  useContentTranslucency = false,
  onNewThread,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onOpenSettings,
}: DesktopTitleBarProps) {
  const headerRef = useRef<HTMLElement>(null);
  const {
    open: threadSidebarOpen,
    effectiveWidthPx: threadSidebarWidthPx,
    compactViewport,
  } = useThreadSidebarChrome();
  /** Under Blur, the trailing divider is anchored to the sidebar shell's right edge; it moves in sync with collapse/expand. */
  const partialBorder = useTranslucency;
  const solidTrailingTitleBar = useTranslucency && !useContentTranslucency;
  const sidebarShellRightInsetPx = useThreadSidebarShellRightInsetPx(headerRef, partialBorder);

  return (
    <header
      ref={headerRef}
      data-spirit-surface="desktop-title-bar"
      className={cn(
        "relative electron-drag flex h-8 w-full shrink-0 overflow-hidden",
        partialBorder ? "border-b-0" : "border-b",
        titleBarSurfaceClass(useTranslucency, !partialBorder),
      )}
      style={{
        // Bound titlebar controls inside Chromium's titleBarOverlay safe area so menu items
        // never collide with physical caption buttons in either LTR or RTL layouts.
        paddingLeft: "env(titlebar-area-x, 0px)",
        paddingRight: "calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100%))",
      }}
    >
      {partialBorder ? (
        <>
          {solidTrailingTitleBar ? (
            <div
              className="pointer-events-none absolute inset-y-0 end-0 bg-background"
              style={{ insetInlineStart: sidebarShellRightInsetPx }}
              aria-hidden
            />
          ) : null}
          <div
            className={cn(
              "pointer-events-none absolute bottom-0 end-0 h-px",
              solidTrailingTitleBar ? "bg-border/55" : "bg-black/5 dark:bg-white/5",
            )}
            style={{ insetInlineStart: sidebarShellRightInsetPx }}
            aria-hidden
          />
        </>
      ) : null}
      <div
        className="flex h-full min-h-0 w-fit shrink-0 items-center gap-1 ps-2"
        style={
          threadSidebarOpen && !compactViewport
            ? { minWidth: threadSidebarShellWidth(true, threadSidebarWidthPx) }
            : undefined
        }
      >
        <TitleBarMenuCluster
          useTranslucency={useTranslucency}
          onNewThread={onNewThread}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onZoomReset={onZoomReset}
          onOpenSettings={onOpenSettings}
        />
      </div>
      <div className="electron-drag relative h-full min-w-0 flex-1" aria-hidden />
    </header>
  );
}
