export type DesktopAutomationWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DesktopAutomationSchedule =
  | { kind: "hourly" }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: DesktopAutomationWeekday; hour: number; minute: number };
