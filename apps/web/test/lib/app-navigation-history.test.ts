import { describe, expect, test } from "vitest";

import {
  areNavigationHistoryEntriesEqual,
  canGoBack,
  canGoForward,
  createEmptyNavigationHistory,
  getCurrentNavigationHistoryEntry,
  pruneNavigationHistory,
  pushNavigationHistory,
  replaceCurrentNavigationHistoryEntry,
  stepNavigationHistory,
  type AppNavigationHistoryEntry,
} from "@/lib/app-navigation-history";

const convA: AppNavigationHistoryEntry = { surface: "conversation", sessionId: "session-a" };
const convB: AppNavigationHistoryEntry = { surface: "conversation", sessionId: "session-b" };
const convNew: AppNavigationHistoryEntry = { surface: "conversation", sessionId: null };
const automations: AppNavigationHistoryEntry = { surface: "automations" };
const automationDetail1: AppNavigationHistoryEntry = {
  surface: "automation-detail",
  automationId: "auto-1",
};
const marketplaceList: AppNavigationHistoryEntry = { surface: "marketplace", extensionId: null };
const marketplaceDetail1: AppNavigationHistoryEntry = {
  surface: "marketplace",
  extensionId: "ext-1",
};
const settingsModels: AppNavigationHistoryEntry = {
  surface: "settings",
  settingsTab: "models",
  extensionSettingsId: null,
};
const settingsAppearance: AppNavigationHistoryEntry = {
  surface: "settings",
  settingsTab: "appearance",
  extensionSettingsId: null,
};
const settingsExt1: AppNavigationHistoryEntry = {
  surface: "settings",
  settingsTab: "models",
  extensionSettingsId: "ext-settings-1",
};

describe("app-navigation-history", () => {
  test("starts empty with both back and forward disabled", () => {
    const empty = createEmptyNavigationHistory();
    expect(canGoBack(empty)).toBe(false);
    expect(canGoForward(empty)).toBe(false);
    expect(getCurrentNavigationHistoryEntry(empty)).toBeNull();
    expect(stepNavigationHistory(empty, "back")).toBeNull();
    expect(stepNavigationHistory(empty, "forward")).toBeNull();
  });

  test("records entries, deduplicates consecutive identical entries, and traverses back/forward", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA);
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(false);

    // Consecutive duplicate is a no-op
    const deduped = pushNavigationHistory(state, {
      surface: "conversation",
      sessionId: "session-a",
    });
    expect(deduped).toBe(state);

    state = pushNavigationHistory(state, automations);
    state = pushNavigationHistory(state, automationDetail1);
    state = pushNavigationHistory(state, marketplaceList);
    state = pushNavigationHistory(state, marketplaceDetail1);
    state = pushNavigationHistory(state, settingsModels);
    state = pushNavigationHistory(state, settingsAppearance);
    state = pushNavigationHistory(state, settingsExt1);

    expect(state.entries).toHaveLength(8);
    expect(state.index).toBe(7);
    expect(canGoBack(state)).toBe(true);
    expect(canGoForward(state)).toBe(false);

    const step1 = stepNavigationHistory(state, "back");
    expect(step1?.target).toEqual(settingsAppearance);
    expect(canGoForward(step1!.state)).toBe(true);

    const step2 = stepNavigationHistory(step1!.state, "back");
    expect(step2?.target).toEqual(settingsModels);

    const forward1 = stepNavigationHistory(step2!.state, "forward");
    expect(forward1?.target).toEqual(settingsAppearance);
  });

  test("truncates forward history when pushing after stepping back", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA);
    state = pushNavigationHistory(state, convB);
    state = pushNavigationHistory(state, settingsModels);

    const back = stepNavigationHistory(state, "back");
    expect(back?.target).toEqual(convB);

    const branched = pushNavigationHistory(back!.state, marketplaceList);
    expect(branched.entries).toEqual([convA, convB, marketplaceList]);
    expect(branched.index).toBe(2);
    expect(canGoForward(branched)).toBe(false);
  });

  test("replaces current entry in place and collapses adjacent duplicates", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA);
    state = pushNavigationHistory(state, convNew);

    const promoted = replaceCurrentNavigationHistoryEntry(state, convB);
    expect(promoted.entries).toEqual([convA, convB]);
    expect(promoted.index).toBe(1);

    // Replacing with an entry equal to the previous one collapses duplicates
    const collapsed = replaceCurrentNavigationHistoryEntry(state, convA);
    expect(collapsed.entries).toEqual([convA]);
    expect(collapsed.index).toBe(0);
    expect(canGoBack(collapsed)).toBe(false);
  });

  test("prunes deleted entries, adjusts index, and collapses resulting adjacent duplicates", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA);
    state = pushNavigationHistory(state, convB);
    state = pushNavigationHistory(state, convA);
    expect(state.entries).toHaveLength(3);
    expect(state.index).toBe(2);

    // Removing the middle session collapses [convA, convA] -> [convA]
    const pruned = pruneNavigationHistory(
      state,
      (entry) => entry.surface !== "conversation" || entry.sessionId !== "session-b",
    );
    expect(pruned.entries).toEqual([convA]);
    expect(pruned.index).toBe(0);
    expect(canGoBack(pruned)).toBe(false);
    expect(canGoForward(pruned)).toBe(false);
  });

  test("pruning an entry before the current index preserves the current target", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA);
    state = pushNavigationHistory(state, automationDetail1);
    state = pushNavigationHistory(state, settingsModels);

    const pruned = pruneNavigationHistory(
      state,
      (entry) => entry.surface !== "automation-detail" || entry.automationId !== "auto-1",
    );
    expect(pruned.entries).toEqual([convA, settingsModels]);
    expect(pruned.index).toBe(1);
    expect(getCurrentNavigationHistoryEntry(pruned)).toEqual(settingsModels);
  });

  test("enforces maxEntries cap from the oldest end", () => {
    let state = createEmptyNavigationHistory();
    state = pushNavigationHistory(state, convA, 2);
    state = pushNavigationHistory(state, convB, 2);
    state = pushNavigationHistory(state, settingsModels, 2);

    expect(state.entries).toEqual([convB, settingsModels]);
    expect(state.index).toBe(1);
  });

  test("treats extension settings entries as equal by extensionSettingsId regardless of settingsTab", () => {
    expect(
      areNavigationHistoryEntriesEqual(
        { surface: "settings", settingsTab: "models", extensionSettingsId: "ext-1" },
        { surface: "settings", settingsTab: "appearance", extensionSettingsId: "ext-1" },
      ),
    ).toBe(true);
    expect(
      areNavigationHistoryEntriesEqual(
        { surface: "settings", settingsTab: "models", extensionSettingsId: "ext-1" },
        { surface: "settings", settingsTab: "models", extensionSettingsId: null },
      ),
    ).toBe(false);
  });
});
