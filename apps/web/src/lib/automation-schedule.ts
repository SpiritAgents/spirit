export {
  formatDesktopAutomationTimeOfDay,
  isValidDesktopAutomationSchedule,
  type DesktopAutomationSchedule,
  type DesktopAutomationWeekday,
} from "@spiritagent/api/lib/automation-schedule";
import {
  formatDesktopAutomationTimeOfDay,
  type DesktopAutomationSchedule,
} from "@spiritagent/api/lib/automation-schedule";

export interface DesktopAutomationScheduleFormatLabels {
  hourly: string;
  dailyPrefix: string;
  weeklyPrefix: string;
  weekdays: readonly string[];
  formatWeekly?(weekday: string, time: string): string;
}

export function formatDesktopAutomationScheduleLabel(
  schedule: DesktopAutomationSchedule,
  labels: DesktopAutomationScheduleFormatLabels,
): string {
  if (schedule.kind === "hourly") {
    return labels.hourly;
  }
  const time = formatDesktopAutomationTimeOfDay(schedule.hour, schedule.minute);
  if (schedule.kind === "daily") {
    return `${labels.dailyPrefix} ${time}`;
  }
  const weekday = labels.weekdays[schedule.weekday] ?? String(schedule.weekday);
  if (labels.formatWeekly) {
    return labels.formatWeekly(weekday, time);
  }
  return `${labels.weeklyPrefix} ${weekday} ${time}`;
}
