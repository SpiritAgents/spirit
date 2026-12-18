import { describe, expect, it } from "vitest";

import {
  formatTriggerLabel,
  normalizeAutomationSchedule,
  normalizeAutomationTrigger,
} from "./triggers.js";

describe("automation schedule and trigger validation", () => {
  it("accepts whole minutes across a local day and all seven weekdays", () => {
    for (const schedule of [
      { kind: "hourly" },
      { kind: "daily", hour: 0, minute: 0 },
      { kind: "daily", hour: 23, minute: 59 },
      { kind: "weekly", weekday: 0, hour: 8, minute: 15 },
      { kind: "weekly", weekday: 6, hour: 8, minute: 15 },
    ]) {
      expect(normalizeAutomationSchedule(schedule)).toEqual(schedule);
      expect(normalizeAutomationTrigger({ kind: "time", schedule })).toEqual({
        kind: "time",
        schedule,
      });
    }
    for (const schedule of [
      { kind: "daily", hour: -1, minute: 0 },
      { kind: "daily", hour: 24, minute: 0 },
      { kind: "daily", hour: 12, minute: 60 },
      { kind: "daily", hour: 12.5, minute: 0 },
      { kind: "weekly", weekday: 7, hour: 8, minute: 15 },
      { kind: "monthly", weekday: 1, hour: 8, minute: 15 },
      [],
      null,
    ]) {
      expect(normalizeAutomationTrigger({ kind: "time", schedule })).toBeUndefined();
    }
  });

  it("requires a named trigger, configuration, display label, and a valid checkpoint", () => {
    const trigger = {
      kind: "extension:personal/demo/alerts",
      config: { channel: "alerts" },
      label: "Alerts",
    };
    expect(normalizeAutomationTrigger(trigger)).toEqual(trigger);
    for (const patch of [
      { label: undefined },
      { kind: "extension:" },
      { config: [] },
      { state: [] },
    ]) {
      expect(normalizeAutomationTrigger({ ...trigger, ...patch })).toBeUndefined();
    }
  });

  it("lets a locale order the weekday and zero-padded time", () => {
    expect(
      formatTriggerLabel(
        { kind: "time", schedule: { kind: "weekly", weekday: 1, hour: 8, minute: 5 } },
        { weekdays: ["Sun", "Mon"], formatWeekly: (day, time) => `${time} (${day})` },
      ),
    ).toBe("08:05 (Mon)");
  });
});
