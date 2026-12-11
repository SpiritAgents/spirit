import { describe, expect, it } from "vitest";
import {
  deduplicateLayoutSessionIds,
  splitPaneAtZoneWithUniqueSession,
  splitPaneWithUniqueSession,
} from "../../src/contexts/conversation-split/layout-helpers";
import {
  collectPaneSessionIds,
  countPanes,
  createLeafNode,
  createSinglePaneLayout,
  splitPaneAt,
  type SplitLayoutNode,
} from "../../src/lib/conversation-split-layout";

describe("conversation-split uniqueness enforcement", () => {
  it("rejects directional splits that would insert a duplicate session ID", () => {
    const base = createSinglePaneLayout("pane-1", "session-a");
    const duplicate = splitPaneWithUniqueSession(
      base,
      "pane-1",
      "horizontal",
      createLeafNode("pane-2", "session-a"),
    );
    expect(duplicate).toBeNull();

    const unique = splitPaneWithUniqueSession(
      base,
      "pane-1",
      "horizontal",
      createLeafNode("pane-2", "session-b"),
    );
    expect(unique).not.toBeNull();
    expect(collectPaneSessionIds(unique!)).toEqual(["session-a", "session-b"]);
  });

  it("rejects drop-zone splits that would insert a duplicate session ID", () => {
    const base = splitPaneAt(
      createSinglePaneLayout("pane-1", "session-a"),
      "pane-1",
      "horizontal",
      createLeafNode("pane-2", "session-b"),
    );
    const duplicate = splitPaneAtZoneWithUniqueSession(
      base,
      "pane-2",
      "bottom",
      createLeafNode("pane-3", "session-a"),
    );
    expect(duplicate).toBeNull();

    const unique = splitPaneAtZoneWithUniqueSession(
      base,
      "pane-2",
      "bottom",
      createLeafNode("pane-3", "session-c"),
    );
    expect(unique).not.toBeNull();
    expect(collectPaneSessionIds(unique!)).toEqual(["session-a", "session-b", "session-c"]);
  });

  it("sanitizes corrupted layouts containing duplicate session IDs on restoration", () => {
    const corrupted: SplitLayoutNode = {
      kind: "split",
      splitId: "split-root",
      direction: "horizontal",
      ratio: 0.5,
      first: createLeafNode("pane-1", "session-a"),
      second: {
        kind: "split",
        splitId: "split-nested",
        direction: "vertical",
        ratio: 0.5,
        first: createLeafNode("pane-2", "session-a"),
        second: createLeafNode("pane-3", "session-b"),
      },
    };

    const sanitized = deduplicateLayoutSessionIds(corrupted);
    expect(countPanes(sanitized)).toBe(2);
    expect(collectPaneSessionIds(sanitized)).toEqual(["session-a", "session-b"]);
  });
});
