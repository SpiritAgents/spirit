import { registerHooks } from "node:module";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { app, BrowserWindow, Menu } from "./electron.mjs";

const modules = new Map([
  ["electron", new URL("./electron.mjs", import.meta.url).href],
  ["@spiritagent/workbench/host/service", new URL("./host-service.mjs", import.meta.url).href],
  ["@spiritagent/sessions/host/storage", import.meta.url],
  ["@spiritagent/sessions/host/remote-control-client", import.meta.url],
]);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = modules.get(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});

export const timeline = [];
export const sessions = [];
export const protocols = [];
export const menuLabels = [];
let override;
let webHostEnabled = false;
let remoteControlGate;
export function resolveConfiguredSpiritDataDir() {
  return path.join(process.env.SPIRIT_DATA_DIR, "configured");
}
export function setSpiritDataDirOverride(dir) {
  override = dir;
  timeline.push("configure");
}
export function spiritDataDir() {
  return override ?? process.env.SPIRIT_DATA_DIR;
}
export function configFilePath() {
  return path.join(spiritDataDir(), "config.json");
}
export async function loadConfig() {
  timeline.push("config");
  return {
    uiLocale: "zh-Hans-CN",
    translucency: "sidebar",
    onboardingCompleted: true,
    trayIcon: true,
    webHost: { enabled: webHostEnabled, host: "127.0.0.1", port: 18800 },
  };
}
export async function callDesktopRemoteControl() {
  if (remoteControlGate) {
    await remoteControlGate.promise;
  }
  return { hostAvailable: true };
}
export async function subscribeDesktopRemoteControl() {
  return () => {};
}

export async function launch({
  primary = true,
  enableWebHost = false,
  blockRemoteControl = false,
} = {}) {
  webHostEnabled = enableWebHost;
  remoteControlGate = blockRemoteControl ? Promise.withResolvers() : undefined;
  app.getPath = () => process.env.SPIRIT_DATA_DIR;
  app.requestSingleInstanceLock = () => {
    timeline.push("lock");
    return primary;
  };
  app.quit = () => timeline.push("quit");
  app.setAsDefaultProtocolClient = (protocol) => protocols.push(protocol);
  Menu.setApplicationMenu = (menu) => {
    timeline.push("menu");
    menuLabels.push(...(menu?.template ?? []).map((item) => item.label));
  };
  const firstLoad = Promise.withResolvers();
  BrowserWindow.prototype.loadFile = async () => {
    timeline.push("window");
    firstLoad.resolve();
  };

  const ready = Promise.withResolvers();
  app.whenReady = () => ready.promise;
  await import("../../../dist-electron/electron/main.js");
  return async () => {
    ready.resolve();
    await firstLoad.promise;
    // Let the post-load tasks flush queued protocol actions and register activation.
    await setImmediate();
  };
}
