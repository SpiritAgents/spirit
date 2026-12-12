/** Renderer-safe automation schedule types and labels. Keep host services out of this module. */

export type DesktopAutomationWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DesktopAutomationSchedule =
  | { kind: "hourly" }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: DesktopAutomationWeekday; hour: number; minute: number };

export function formatDesktopAutomationTimeOfDay(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function isValidHour(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23;
}

function isValidMinute(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 59;
}

function isValidWeekday(value: unknown): value is DesktopAutomationWeekday {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

export function isValidDesktopAutomationSchedule(
  schedule: unknown,
): schedule is DesktopAutomationSchedule {
  if (typeof schedule !== "object" || schedule === null || Array.isArray(schedule)) {
    return false;
  }
  const record = schedule as Record<string, unknown>;
  if (record.kind === "hourly") {
    return true;
  }
  if (record.kind === "daily") {
    return isValidHour(record.hour) && isValidMinute(record.minute);
  }
  if (record.kind === "weekly") {
    return (
      isValidWeekday(record.weekday) && isValidHour(record.hour) && isValidMinute(record.minute)
    );
  }
  return false;
}
