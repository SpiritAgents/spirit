import { EventEmitter } from "node:events";

const noop = () => {};
export const app = Object.assign(new EventEmitter(), {
  setName: noop,
  getPath: () => "/virtual-user-data",
  setPath: noop,
  getVersion: () => "0.0.0-test",
  getLocale: () => "en-US",
  getPreferredSystemLanguages: () => ["en-US"],
  focus: noop,
  setJumpList: () => "ok",
  isPackaged: true,
  dock: { setMenu: noop, setBadge: noop, bounce: () => 0 },
});

export class BrowserWindow extends EventEmitter {
  static windows = [];
  static getAllWindows() {
    return this.windows.filter((win) => !win.destroyed);
  }
  static getFocusedWindow() {
    return this.getAllWindows().find((win) => win.isFocused()) ?? null;
  }
  static fromWebContents(wc) {
    return this.getAllWindows().find((win) => win.webContents === wc) ?? null;
  }

  constructor({ show = true } = {}) {
    super();
    this.id = BrowserWindow.windows.push(this);
    this.visible = show;
    this.focused = show;
    this.minimized = false;
    this.destroyed = false;
    this.channels = [];
    this.webContents = Object.assign(new EventEmitter(), {
      id: this.id,
      isDestroyed: () => this.destroyed,
      isCrashed: () => false,
      isLoading: () => false,
      setZoomFactor: noop,
      setWindowOpenHandler: noop,
      executeJavaScript: async () => null,
      send: (channel) => this.channels.push(channel),
      loadURL: async () => {},
    });
  }
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  isFocused() {
    return this.focused;
  }
  isFullScreen() {
    return false;
  }
  isMaximized() {
    return false;
  }
  getBounds() {
    return { x: 0, y: 0, width: 1280, height: 800 };
  }
  setVibrancy() {}
  setBackgroundMaterial() {}
  setBackgroundColor() {}
  setTitleBarOverlay() {}
  async loadFile() {}
  async loadURL() {}
  show() {
    this.visible = true;
    this.emit("show");
  }
  focus() {
    this.focused = true;
    this.emit("focus");
  }
  restore() {
    this.minimized = false;
    this.emit("restore");
  }
  destroy() {
    this.destroyed = true;
    this.webContents.emit("destroyed");
    this.emit("closed");
  }
}

export const ipcMain = { on: noop, handle: noop };
export const nativeTheme = {
  shouldUseDarkColors: false,
  themeSource: "system",
  on: noop,
  off: noop,
};
export const protocol = { registerSchemesAsPrivileged: noop, handle: noop };
export const session = { defaultSession: { webRequest: { onBeforeRequest: noop } } };
export const shell = { openExternal: async () => {} };
export const dialog = {};
export const clipboard = {
  readImage: () => ({ isEmpty: () => true }),
  availableFormats: () => [],
  readText: () => "",
};
export const Menu = {
  buildFromTemplate: (template) => ({ template, getMenuItemById: () => null, popup: noop }),
  setApplicationMenu: noop,
  getApplicationMenu: () => null,
};
export class Tray extends EventEmitter {
  setToolTip() {}
  setContextMenu() {}
  setImage() {}
  destroy() {}
}
export const nativeImage = {
  createFromPath: () => ({ isEmpty: () => true, setTemplateImage: noop }),
  createEmpty: () => ({}),
};
export const Notification = { isSupported: () => false };
export const powerMonitor = new EventEmitter();
const display = { workArea: { x: 0, y: 0, width: 1280, height: 800 } };
export const screen = { getAllDisplays: () => [display], getPrimaryDisplay: () => display };
export const net = {};
export const webContents = {
  fromId: () => null,
  getAllWebContents: () => [],
  getFocusedWebContents: () => null,
};
