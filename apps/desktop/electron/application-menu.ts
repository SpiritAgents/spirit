import { BrowserWindow, Menu, app, clipboard, dialog, webContents } from "electron";

import { siteDocsUrl } from "../src/lib/docs-links.js";
import {
  DISABLED_EDIT_COMMAND_STATE,
  EDIT_MENU_ITEM_IDS,
  parseEditCommandState,
  type EditCommand,
  type EditCommandState,
} from "@spiritagent/api/desktop-bridge";
import i18nHost from "@spiritagent/i18n/host";
import {
  dispatchEditMenuCommand,
  resolveEditMenuRoutingTarget,
  resolveEffectiveEditCommandState,
  type EditMenuRoutingTarget,
} from "./edit-menu-routing.js";
import { refreshEditCommandStatePasteability } from "./edit-menu-paste-sync.js";
import { setStartDictationMenuEnabled } from "./macos-appkit.js";
import { reloadMainWindow } from "./main-window.js";
import { PRODUCT_DISPLAY_NAME } from "./product-display-name.js";

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const isDevChrome = Boolean(process.env.VITE_DEV_SERVER_URL) || !app.isPackaged;

let lastEditCommandState: EditCommandState = { ...DISABLED_EDIT_COMMAND_STATE };
const trackedEditFocusWebContents = new WeakSet<Electron.WebContents>();
let editFocusTrackingInstalled = false;
let browserWindowFocusListenerInstalled = false;

function menuLabel(key: string, options?: Record<string, unknown>): string {
  return i18nHost.t(`titleBar.${key}`, options);
}

function commandOrControlAccelerator(accelerator: string): string {
  if (process.platform === "darwin") {
    return accelerator;
  }
  return accelerator.replaceAll("Command", "Control");
}

function focusedWindow(win?: BrowserWindow): BrowserWindow | undefined {
  const target = win ?? BrowserWindow.getFocusedWindow();
  if (!target || target.isDestroyed()) {
    return undefined;
  }
  return target;
}

function sendNewSession(win?: BrowserWindow): void {
  const target = focusedWindow(win);
  if (target) {
    target.webContents.send("desktop:new-session");
  }
}

function sendOpenSettings(win?: BrowserWindow): void {
  const target = focusedWindow(win);
  if (target) {
    target.webContents.send("desktop:open-settings");
  }
}

type UiLayoutZoomAction = "in" | "out" | "reset";

function sendUiLayoutZoom(action: UiLayoutZoomAction, win?: BrowserWindow): void {
  const target = focusedWindow(win);
  if (target) {
    target.webContents.send("desktop:ui-layout-zoom", action);
  }
}

function resolveCurrentEditMenuTarget(win?: BrowserWindow): EditMenuRoutingTarget {
  const focusedContents = webContents.getFocusedWebContents();
  const ownerWindow =
    focusedContents && !focusedContents.isDestroyed()
      ? BrowserWindow.fromWebContents(focusedContents)
      : null;
  const ownerWindowWebContentsId =
    ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow.webContents.id : null;
  const fallbackHost = focusedWindow(win);
  return resolveEditMenuRoutingTarget({
    focusedContents,
    ownerWindowWebContentsId,
    fallbackHostContents: fallbackHost?.webContents,
  });
}

function sendEditCommand(command: EditCommand, win?: BrowserWindow): void {
  dispatchEditMenuCommand(resolveCurrentEditMenuTarget(win), command);
}

function requestEditCommandStateRefresh(win?: BrowserWindow): void {
  const target = focusedWindow(win);
  if (target) {
    target.webContents.send("desktop:request-edit-command-state");
  }
}

function editMenuItems(win?: BrowserWindow): Electron.MenuItemConstructorOptions[] {
  const state = resolveEffectiveEditCommandState(
    resolveCurrentEditMenuTarget(win).kind,
    lastEditCommandState,
  );
  return [
    {
      id: EDIT_MENU_ITEM_IDS.undo,
      label: menuLabel("undo"),
      accelerator: commandOrControlAccelerator("Command+Z"),
      enabled: state.canUndo,
      click: () => {
        sendEditCommand("undo", win);
      },
    },
    {
      id: EDIT_MENU_ITEM_IDS.redo,
      label: menuLabel("redo"),
      accelerator: commandOrControlAccelerator("Shift+Command+Z"),
      enabled: state.canRedo,
      click: () => {
        sendEditCommand("redo", win);
      },
    },
    { type: "separator" },
    {
      id: EDIT_MENU_ITEM_IDS.cut,
      label: menuLabel("cut"),
      accelerator: commandOrControlAccelerator("Command+X"),
      enabled: state.canCut,
      click: () => {
        sendEditCommand("cut", win);
      },
    },
    {
      id: EDIT_MENU_ITEM_IDS.copy,
      label: menuLabel("copy"),
      accelerator: commandOrControlAccelerator("Command+C"),
      enabled: state.canCopy,
      click: () => {
        sendEditCommand("copy", win);
      },
    },
    {
      id: EDIT_MENU_ITEM_IDS.paste,
      label: menuLabel("paste"),
      accelerator: commandOrControlAccelerator("Command+V"),
      enabled: state.canPaste,
      click: () => {
        sendEditCommand("paste", win);
      },
    },
    { type: "separator" },
    {
      id: EDIT_MENU_ITEM_IDS.selectAll,
      label: menuLabel("selectAll"),
      accelerator: commandOrControlAccelerator("Command+A"),
      enabled: state.canSelectAll,
      click: () => {
        sendEditCommand("selectAll", win);
      },
    },
    ...macOSEditMenuSystemBeacons(),
  ];
}

/**
 * AppKit injects Autofill / Start Dictation / Emoji & Symbols only when the Edit
 * menu contains items whose action is a first-responder selector (copy:, paste:, …).
 * Custom click items do not use those selectors, so the system block disappears.
 * Hidden role items restore the selectors without a second visible Cut/Copy row
 * and without taking accelerators from the contextual items above.
 */
function macOSEditMenuSystemBeacons(): Electron.MenuItemConstructorOptions[] {
  if (process.platform !== "darwin") {
    return [];
  }
  const beacon = (
    role: "cut" | "copy" | "paste" | "selectAll",
  ): Electron.MenuItemConstructorOptions => ({
    role,
    visible: false,
    registerAccelerator: false,
    acceleratorWorksWhenHidden: false,
  });
  return [beacon("cut"), beacon("copy"), beacon("paste"), beacon("selectAll")];
}

function openDocumentation(win?: BrowserWindow): void {
  const target = focusedWindow(win);
  if (!target || target.webContents.isDestroyed()) {
    return;
  }
  const url = siteDocsUrl(i18nHost.language, "");
  if (!isHttpUrl(url)) {
    return;
  }
  target.webContents.send("desktop:open-url", { url });
}

function documentationMenuItem(win?: BrowserWindow): Electron.MenuItemConstructorOptions {
  return {
    label: menuLabel("documentation"),
    click: (_item, focused) => {
      openDocumentation(focused instanceof BrowserWindow ? focused : win);
    },
  };
}

function viewMenuItems(win?: BrowserWindow): Electron.MenuItemConstructorOptions[] {
  return [
    ...(isDevChrome
      ? ([
          {
            label: menuLabel("reload"),
            accelerator: commandOrControlAccelerator("Command+R"),
            click: (_item, focused) => {
              const target = focused instanceof BrowserWindow ? focused : focusedWindow(win);
              if (target) {
                reloadMainWindow(target);
              }
            },
          },
          {
            label: menuLabel("forceReload"),
            accelerator: commandOrControlAccelerator("Shift+Command+R"),
            click: (_item, focused) => {
              const target = focused instanceof BrowserWindow ? focused : focusedWindow(win);
              if (target) {
                reloadMainWindow(target, { ignoreCache: true });
              }
            },
          },
          { role: "toggleDevTools" as const, label: menuLabel("devTools") },
          { type: "separator" as const },
        ] satisfies Electron.MenuItemConstructorOptions[])
      : []),
    // UI layout scale — not Electron webContents zoomIn/zoomOut/resetZoom roles.
    {
      label: menuLabel("zoomIn"),
      accelerator: commandOrControlAccelerator("Command+Plus"),
      click: () => {
        sendUiLayoutZoom("in", win);
      },
    },
    {
      label: menuLabel("zoomOut"),
      accelerator: commandOrControlAccelerator("Command+-"),
      click: () => {
        sendUiLayoutZoom("out", win);
      },
    },
    {
      label: menuLabel("zoomReset"),
      accelerator: commandOrControlAccelerator("Command+0"),
      click: () => {
        sendUiLayoutZoom("reset", win);
      },
    },
    { type: "separator" },
    { role: "togglefullscreen", label: menuLabel("toggleFullscreen") },
  ];
}

function appMenuItems(): Electron.MenuItemConstructorOptions[] {
  const appName = PRODUCT_DISPLAY_NAME;
  return [
    { role: "about", label: menuLabel("about") },
    { type: "separator" },
    {
      label: menuLabel("settings"),
      accelerator: "Command+,",
      click: () => {
        sendOpenSettings();
      },
    },
    { type: "separator" },
    { role: "services", label: menuLabel("services") },
    { type: "separator" },
    { role: "hide", label: menuLabel("hideApp", { appName }) },
    { role: "hideOthers", label: menuLabel("hideOthers") },
    { role: "unhide", label: menuLabel("showAll") },
    { type: "separator" },
    { role: "quit", label: menuLabel("quitApp", { appName }) },
  ];
}

function linuxFileMenuItems(): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: menuLabel("newThread"),
      accelerator: "Control+N",
      click: () => {
        sendNewSession();
      },
    },
    { type: "separator" },
    {
      label: menuLabel("settings"),
      accelerator: "Control+,",
      click: () => {
        sendOpenSettings();
      },
    },
    { type: "separator" },
    { role: "quit", label: menuLabel("quit") },
  ];
}

function editSubmenu(win?: BrowserWindow): Electron.MenuItemConstructorOptions {
  return {
    id: "edit-menu",
    label: menuLabel("edit"),
    submenu: editMenuItems(win),
  };
}

function buildMacOSApplicationMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: PRODUCT_DISPLAY_NAME,
      submenu: appMenuItems(),
    },
    {
      label: menuLabel("file"),
      submenu: [
        {
          label: menuLabel("newThread"),
          accelerator: "Command+N",
          click: () => {
            sendNewSession();
          },
        },
        { type: "separator" },
        { role: "close", label: menuLabel("close") },
      ],
    },
    editSubmenu(),
    {
      label: menuLabel("view"),
      submenu: viewMenuItems(),
    },
    {
      label: menuLabel("window"),
      submenu: [
        { role: "minimize", label: menuLabel("minimize") },
        { role: "zoom", label: menuLabel("zoom") },
        { type: "separator" },
        { role: "front", label: menuLabel("bringAllToFront") },
      ],
    },
    {
      // AppKit adds the Help search field and system items such as Send Feedback to Apple
      // only after this menu is registered as the application Help menu.
      role: "help",
      label: menuLabel("help"),
      submenu: [documentationMenuItem()],
    },
  ];
}

function buildLinuxApplicationMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: menuLabel("file"),
      submenu: linuxFileMenuItems(),
    },
    editSubmenu(),
    {
      label: menuLabel("view"),
      submenu: viewMenuItems(),
    },
    {
      label: menuLabel("window"),
      submenu: [
        { role: "minimize", label: menuLabel("minimize") },
        { role: "zoom", label: menuLabel("zoom") },
        { role: "close", label: menuLabel("close") },
      ],
    },
    {
      label: menuLabel("help"),
      submenu: [
        documentationMenuItem(),
        {
          label: menuLabel("about"),
          click: () => {
            const target = focusedWindow();
            if (!target) {
              return;
            }
            void dialog.showMessageBox(target, {
              type: "info",
              title: PRODUCT_DISPLAY_NAME,
              message: PRODUCT_DISPLAY_NAME,
              detail: menuLabel("versionDetail", { version: app.getVersion() }),
            });
          },
        },
      ],
    },
  ];
}

function trackEditFocusWebContents(contents: Electron.WebContents): void {
  if (trackedEditFocusWebContents.has(contents) || contents.isDestroyed()) {
    return;
  }
  trackedEditFocusWebContents.add(contents);
  const sync = () => {
    syncEditMenuStateForCurrentFocus();
  };
  contents.on("focus", sync);
  contents.on("devtools-focused", sync);
  contents.on("devtools-closed", sync);
  contents.once("destroyed", sync);
}

function ensureEditFocusTracking(): void {
  if (editFocusTrackingInstalled) {
    return;
  }
  editFocusTrackingInstalled = true;
  for (const contents of webContents.getAllWebContents()) {
    trackEditFocusWebContents(contents);
  }
  app.on("web-contents-created", (_event, contents) => {
    trackEditFocusWebContents(contents);
  });
}

function refreshPasteabilityFromClipboard(): void {
  const refreshed = refreshEditCommandStatePasteability(lastEditCommandState, clipboard);
  if (refreshed !== lastEditCommandState) {
    lastEditCommandState = refreshed;
    syncEditMenuStateForCurrentFocus();
  }
}

function ensureBrowserWindowFocusEditSync(): void {
  if (browserWindowFocusListenerInstalled) {
    return;
  }
  browserWindowFocusListenerInstalled = true;
  app.on("browser-window-focus", (_event, win) => {
    refreshPasteabilityFromClipboard();
    requestEditCommandStateRefresh(win);
  });
}

function attachEditMenuWillShow(menu: Electron.Menu): void {
  const edit = menu.getMenuItemById("edit-menu");
  edit?.submenu?.on("menu-will-show", () => {
    refreshPasteabilityFromClipboard();
    const target = resolveCurrentEditMenuTarget();
    const effective = resolveEffectiveEditCommandState(target.kind, lastEditCommandState);
    applyEditCommandStateToMenu(effective);
    setStartDictationMenuEnabled(effective.canDictate);
    if (target.kind === "host") {
      requestEditCommandStateRefresh();
    }
  });
}

function installApplicationMenu(template: Electron.MenuItemConstructorOptions[]): void {
  ensureEditFocusTracking();
  ensureBrowserWindowFocusEditSync();
  const menu = Menu.buildFromTemplate(template);
  attachEditMenuWillShow(menu);
  Menu.setApplicationMenu(menu);
  syncEditMenuStateForCurrentFocus();
}

/** macOS system menu bar: the standard application menu plus a "New Session" item under File. */
function setMacOSApplicationMenu(): void {
  installApplicationMenu(buildMacOSApplicationMenuTemplate());
}

/** Linux: File / Edit / View / Window / Help without macOS app-menu roles. */
function setLinuxApplicationMenu(): void {
  installApplicationMenu(buildLinuxApplicationMenuTemplate());
}

export function setDesktopApplicationMenu(): void {
  if (process.platform === "win32") {
    Menu.setApplicationMenu(null);
    return;
  }
  if (process.platform === "darwin") {
    setMacOSApplicationMenu();
    return;
  }
  setLinuxApplicationMenu();
}

function applyEditCommandStateToMenu(state: EditCommandState): void {
  const menu = Menu.getApplicationMenu();
  if (!menu) {
    return;
  }
  const enabledById: Array<[string, boolean]> = [
    [EDIT_MENU_ITEM_IDS.undo, state.canUndo],
    [EDIT_MENU_ITEM_IDS.redo, state.canRedo],
    [EDIT_MENU_ITEM_IDS.cut, state.canCut],
    [EDIT_MENU_ITEM_IDS.copy, state.canCopy],
    [EDIT_MENU_ITEM_IDS.paste, state.canPaste],
    [EDIT_MENU_ITEM_IDS.selectAll, state.canSelectAll],
  ];
  for (const [id, enabled] of enabledById) {
    const item = menu.getMenuItemById(id);
    if (item) {
      item.enabled = enabled;
    }
  }
  setStartDictationMenuEnabled(state.canDictate);
}

function syncEditMenuStateForCurrentFocus(): EditCommandState {
  const target = resolveCurrentEditMenuTarget();
  const effective = resolveEffectiveEditCommandState(target.kind, lastEditCommandState);
  applyEditCommandStateToMenu(effective);
  return effective;
}

export function rememberEditCommandState(value: unknown): EditCommandState | null {
  const state = parseEditCommandState(value);
  if (!state) {
    return null;
  }
  lastEditCommandState = state;
  syncEditMenuStateForCurrentFocus();
  return state;
}
