import {
  BrowserWindow,
  Menu,
  clipboard,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";

import i18nHost from "@spiritagent/i18n/host";

type ContextMenuEditFlags = Pick<
  ContextMenuParams["editFlags"],
  "canUndo" | "canRedo" | "canCut" | "canCopy" | "canPaste" | "canSelectAll"
>;

export type ContextMenuInput = {
  isEditable: boolean;
  selectionText: string;
  linkURL?: string;
  editFlags: ContextMenuEditFlags;
};

export interface MainWindowContextMenuActions {
  undo: () => void;
  redo: () => void;
  cut: () => void;
  copy: () => void;
  paste: () => void;
  selectAll: () => void;
}

export interface WebViewContextMenuOptions {
  canControl: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  openLink?: (url: string) => void;
  copyLink: (url: string) => void;
  toggleDevTools?: () => void;
  actions: MainWindowContextMenuActions;
}

function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function appendSection(
  target: MenuItemConstructorOptions[],
  section: MenuItemConstructorOptions[],
): void {
  if (section.length === 0) {
    return;
  }
  if (target.length > 0) {
    target.push({ type: "separator" });
  }
  target.push(...section);
}

/**
 * Builds edit/selection context menu items for native inputs and selectable text in the main
 * window. Returns an empty array when the click target has neither an editable field nor a
 * non-empty text selection so empty chrome areas do not show a menu.
 */
export function buildMainWindowContextMenuTemplate(
  params: ContextMenuInput,
  actions: MainWindowContextMenuActions,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (params.isEditable) {
    appendSection(items, [
      {
        label: i18nHost.t("titleBar.undo"),
        enabled: params.editFlags.canUndo,
        click: actions.undo,
      },
      {
        label: i18nHost.t("titleBar.redo"),
        enabled: params.editFlags.canRedo,
        click: actions.redo,
      },
    ]);
    appendSection(items, [
      {
        label: i18nHost.t("titleBar.cut"),
        enabled: params.editFlags.canCut,
        click: actions.cut,
      },
      {
        label: i18nHost.t("titleBar.copy"),
        enabled: params.editFlags.canCopy,
        click: actions.copy,
      },
      {
        label: i18nHost.t("titleBar.paste"),
        enabled: params.editFlags.canPaste,
        click: actions.paste,
      },
    ]);
    appendSection(items, [
      {
        label: i18nHost.t("titleBar.selectAll"),
        enabled: params.editFlags.canSelectAll,
        click: actions.selectAll,
      },
    ]);
    return items;
  }

  if (params.selectionText.trim().length > 0) {
    appendSection(items, [
      {
        label: i18nHost.t("titleBar.copy"),
        enabled: params.editFlags.canCopy,
        click: actions.copy,
      },
      {
        label: i18nHost.t("titleBar.selectAll"),
        enabled: params.editFlags.canSelectAll,
        click: actions.selectAll,
      },
    ]);
  }
  return items;
}

/**
 * Builds a native context menu for embedded extension `<webview>` guests, covering edit/selection
 * operations, HTTP(S) link actions, navigation, and DevTools toggle.
 */
export function buildWebViewContextMenuTemplate(
  params: ContextMenuInput,
  options: WebViewContextMenuOptions,
): MenuItemConstructorOptions[] {
  const items = buildMainWindowContextMenuTemplate(params, options.actions);

  const linkUrl = typeof params.linkURL === "string" ? params.linkURL.trim() : "";
  if (linkUrl && isHttpOrHttpsUrl(linkUrl)) {
    const linkSection: MenuItemConstructorOptions[] = [];
    if (options.canControl && options.openLink) {
      linkSection.push({
        label: i18nHost.t("contextMenu.openLinkInNewTab"),
        click: () => options.openLink?.(linkUrl),
      });
    }
    linkSection.push({
      label: i18nHost.t("contextMenu.copyLinkAddress"),
      click: () => options.copyLink(linkUrl),
    });
    appendSection(items, linkSection);
  }

  if (options.canControl) {
    appendSection(items, [
      {
        label: i18nHost.t("common.back"),
        enabled: options.canGoBack,
        click: options.goBack,
      },
      {
        label: i18nHost.t("contextMenu.forward"),
        enabled: options.canGoForward,
        click: options.goForward,
      },
      {
        label: i18nHost.t("titleBar.reload"),
        click: options.reload,
      },
    ]);
    if (options.toggleDevTools) {
      appendSection(items, [
        {
          label: i18nHost.t("titleBar.devTools"),
          click: options.toggleDevTools,
        },
      ]);
    }
  }

  return items;
}

function webContentsEditActions(target: WebContents): MainWindowContextMenuActions {
  return {
    undo: () => {
      if (!target.isDestroyed()) target.undo();
    },
    redo: () => {
      if (!target.isDestroyed()) target.redo();
    },
    cut: () => {
      if (!target.isDestroyed()) target.cut();
    },
    copy: () => {
      if (!target.isDestroyed()) target.copy();
    },
    paste: () => {
      if (!target.isDestroyed()) target.paste();
    },
    selectAll: () => {
      if (!target.isDestroyed()) target.selectAll();
    },
  };
}

export function attachMainWindowContextMenu(window: BrowserWindow): void {
  window.webContents.on("context-menu", (_event, params) => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return;
    }
    const template = buildMainWindowContextMenuTemplate(
      params,
      webContentsEditActions(window.webContents),
    );
    if (template.length === 0) {
      return;
    }
    Menu.buildFromTemplate(template).popup({ window });
  });
}

export function popupWebViewContextMenu(
  host: WebContents,
  guest: WebContents,
  params: ContextMenuParams,
  options: Omit<WebViewContextMenuOptions, "actions" | "copyLink">,
): void {
  if (guest.isDestroyed() || host.isDestroyed?.()) {
    return;
  }
  const template = buildWebViewContextMenuTemplate(params, {
    ...options,
    copyLink: (url) => clipboard.writeText(url),
    actions: webContentsEditActions(guest),
  });
  if (template.length === 0) {
    return;
  }
  const ownerWindow = BrowserWindow.fromWebContents(host) ?? undefined;
  Menu.buildFromTemplate(template).popup(ownerWindow ? { window: ownerWindow } : {});
}
