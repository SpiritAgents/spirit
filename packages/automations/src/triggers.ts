/** Shared by the management page, creation tool, and daemon-side store. */
import type { JsonObject } from "@spiritagent/agent-core";

import type {
  AutomationWeekday,
  AutomationTimeSchedule,
  AutomationTrigger,
} from "@spiritagent/extension-sdk/automation";

export function normalizeAutomationSchedule(value: unknown): AutomationTimeSchedule | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const schedule = value as Partial<AutomationTimeSchedule>;
  if (schedule.kind === "hourly") {
    return { kind: "hourly" };
  }
  if (schedule.kind === "daily") {
    const hour = normalizeHour(schedule.hour);
    const minute = normalizeMinute(schedule.minute);
    if (hour === undefined || minute === undefined) {
      return undefined;
    }
    return { kind: "daily", hour, minute };
  }
  if (schedule.kind === "weekly") {
    const weekday = normalizeWeekday(schedule.weekday);
    const hour = normalizeHour(schedule.hour);
    const minute = normalizeMinute(schedule.minute);
    if (weekday === undefined || hour === undefined || minute === undefined) {
      return undefined;
    }
    return { kind: "weekly", weekday, hour, minute };
  }
  return undefined;
}

export function normalizeAutomationTrigger(value: unknown): AutomationTrigger | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<AutomationTrigger> & {
    schedule?: unknown;
    config?: JsonObject;
    label?: string;
    state?: JsonObject;
  };
  if (record.kind === "time") {
    const schedule = normalizeAutomationSchedule(record.schedule);
    if (!schedule) {
      return undefined;
    }
    return { kind: "time", schedule };
  }

  if (
    typeof record.kind === "string" &&
    record.kind.startsWith("extension:") &&
    record.kind.length > "extension:".length
  ) {
    const config = normalizeJsonObject(record.config);
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!config || !label) {
      return undefined;
    }
    const state = record.state === undefined ? undefined : normalizeJsonObject(record.state);
    if (record.state !== undefined && !state) {
      return undefined;
    }
    return {
      kind: record.kind as `extension:${string}`,
      config,
      label,
      ...(state ? { state } : {}),
    };
  }
  return undefined;
}

function normalizeJsonObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

export function automationTimeScheduleFromTrigger(
  trigger: AutomationTrigger,
): AutomationTimeSchedule | undefined {
  return trigger.kind === "time" ? trigger.schedule : undefined;
}

export type TriggerFormatLabels = ScheduleFormatLabels;

export function formatTriggerLabel(
  trigger: AutomationTrigger,
  labels?: Partial<TriggerFormatLabels>,
): string {
  if (trigger.kind === "time") {
    return formatScheduleLabel(trigger.schedule, labels);
  }
  return trigger.label;
}

export function formatScheduleLabel(
  schedule: AutomationTimeSchedule,
  labels?: Partial<ScheduleFormatLabels>,
): string {
  const l = { ...defaultScheduleFormatLabels(), ...labels };
  if (schedule.kind === "hourly") {
    return l.hourly;
  }
  const time = formatTimeOfDay(schedule.hour, schedule.minute);
  if (schedule.kind === "daily") {
    return `${l.dailyPrefix} ${time}`;
  }
  const weekday = l.weekdays[schedule.weekday] ?? String(schedule.weekday);
  if (l.formatWeekly) {
    return l.formatWeekly(weekday, time);
  }
  return `${l.weeklyPrefix} ${weekday} ${time}`;
}

export interface ScheduleFormatLabels {
  hourly: string;
  dailyPrefix: string;
  weeklyPrefix: string;
  weekdays: readonly string[];
  formatWeekly?(weekday: string, time: string): string;
}

function defaultScheduleFormatLabels(): ScheduleFormatLabels {
  return {
    hourly: "Hourly",
    dailyPrefix: "Daily",
    weeklyPrefix: "Weekly",
    weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    formatWeekly: (weekday, time) => `Weekly ${weekday} ${time}`,
  };
}

function normalizeHour(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 23) {
    return undefined;
  }
  return value;
}

function normalizeMinute(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 59) {
    return undefined;
  }
  return value;
}

function normalizeWeekday(value: unknown): AutomationWeekday | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 6) {
    return undefined;
  }
  return value as AutomationWeekday;
}

export function formatTimeOfDay(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
