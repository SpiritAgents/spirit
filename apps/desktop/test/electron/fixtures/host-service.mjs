import {
  resolveConfiguredSpiritDataDir,
  sessions,
  spiritDataDir,
  timeline,
} from "./main-process.mjs";

// The real service captures its data directory during module evaluation.
timeline.push(
  spiritDataDir() === resolveConfiguredSpiritDataDir() ? "configured service" : "default service",
);

export function setDesktopExtensionHostAdapter() {
  timeline.push("adapter");
}
export async function shutdownDesktopHostService() {
  timeline.push("shutdown");
}
export async function invokeDesktopHostCommand(command, payload) {
  if (command === "openSession") {
    sessions.push(payload.sessionId);
    return { remoteControl: {}, config: {}, conversation: {} };
  }
  return [];
}
export function setDesktopNotificationAdapter() {}
export function setDesktopMcpAppSandboxUrlProvider() {}
const subscribe = () => () => {};
export {
  subscribe as subscribeDesktopExtensionTabEvents,
  subscribe as subscribeDesktopExtensionWebViewEvents,
  subscribe as subscribeDesktopAutomationsUpdates,
  subscribe as subscribeDesktopDreamUpdates,
  subscribe as subscribeDesktopSessionListUpdates,
  subscribe as subscribeDesktopTasksUpdates,
  subscribe as subscribeDesktopWorkspaceToolTabsUpdates,
};
