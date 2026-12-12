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

export function isValidDesktopAutomationTrigger(
  trigger: unknown,
): trigger is DesktopAutomationTrigger {
  if (typeof trigger !== "object" || trigger === null || Array.isArray(trigger)) {
    return false;
  }
  const record = trigger as Record<string, unknown>;
  if (record.kind === "time") {
    return isValidDesktopAutomationSchedule(record.schedule);
  }
  return (
    typeof record.kind === "string" &&
    record.kind.startsWith("extension:") &&
    record.kind.length > "extension:".length &&
    typeof record.label === "string" &&
    typeof record.config === "object" &&
    record.config !== null &&
    !Array.isArray(record.config)
  );
}
