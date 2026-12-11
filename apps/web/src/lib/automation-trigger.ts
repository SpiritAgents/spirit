export type { DesktopAutomationSchedule } from "@spiritagent/api/lib/automation-schedule";
export {
  isValidDesktopAutomationTrigger,
  type DesktopAutomationExtensionTrigger,
  type DesktopAutomationTrigger,
} from "@spiritagent/api/lib/automation-trigger";
import type { DesktopAutomationSchedule } from "@spiritagent/api/lib/automation-schedule";
import type { DesktopAutomationTrigger } from "@spiritagent/api/lib/automation-trigger";
import {
  formatDesktopAutomationScheduleLabel,
  type DesktopAutomationScheduleFormatLabels,
} from "./automation-schedule.js";

export type DesktopAutomationTriggerFormatLabels = DesktopAutomationScheduleFormatLabels;

export function formatDesktopAutomationTriggerLabel(
  trigger: DesktopAutomationTrigger,
  labels: DesktopAutomationTriggerFormatLabels,
): string {
  if (trigger.kind === "time") {
    return formatDesktopAutomationScheduleLabel(trigger.schedule, labels);
  }
  return trigger.label.trim() || trigger.kind;
}

export function defaultDesktopTimeTrigger(
  schedule: DesktopAutomationSchedule = { kind: "daily", hour: 20, minute: 0 },
): DesktopAutomationTrigger {
  return { kind: "time", schedule };
}
