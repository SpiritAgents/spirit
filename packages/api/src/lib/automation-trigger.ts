import type { JsonObject } from "@spiritagent/agent-core";
import type { DesktopAutomationSchedule } from "./automation-schedule.js";

export interface DesktopAutomationExtensionTrigger {
  kind: `extension:${string}`;
  config: JsonObject;
  label: string;
  state?: JsonObject;
}

export type DesktopAutomationTrigger =
  | { kind: "time"; schedule: DesktopAutomationSchedule }
  | DesktopAutomationExtensionTrigger;
