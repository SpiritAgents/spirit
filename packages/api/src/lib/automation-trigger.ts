/** Renderer-safe automation trigger types and labels. Keep host services out of this module. */

import type { JsonObject } from "@spiritagent/agent-core";

import type { DesktopAutomationSchedule } from "./automation-schedule.js";
import { isValidDesktopAutomationSchedule } from "./automation-schedule.js";

export interface DesktopAutomationExtensionTrigger {
  kind: `extension:${string}`;
  config: JsonObject;
  label: string;
  state?: JsonObject;
}

export type DesktopAutomationTrigger =
  | { kind: "time"; schedule: DesktopAutomationSchedule }
  | DesktopAutomationExtensionTrigger;

export function isValidDesktopAutomationTrigger(trigger: DesktopAutomationTrigger): boolean {
  if (trigger.kind === "time") {
    return isValidDesktopAutomationSchedule(trigger.schedule);
  }
  return Boolean(
    trigger.kind.startsWith("extension:") && trigger.config && !Array.isArray(trigger.config),
  );
}
