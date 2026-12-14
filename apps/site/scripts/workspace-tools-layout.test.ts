import assert from "node:assert/strict";
import test from "node:test";

import type * as LayoutPrefsModule from "../src/lib/layout-prefs";

const {
  WORKSPACE_TOOLS_DEFAULT_WIDTH_PX,
  WORKSPACE_TOOLS_MIN_WIDTH_PX,
  computeDesignModeWorkspaceToolsWidthPx,
  computeWorkspaceToolsMaxWidthPx,
  readWorkspaceToolsWidthPx,
} = (await import(
  new URL("../src/lib/layout-prefs.ts", import.meta.url).href
)) as typeof LayoutPrefsModule;

test("workspace tools dock defaults wide enough to display all tool tabs without truncation", () => {
  assert.equal(WORKSPACE_TOOLS_MIN_WIDTH_PX, 240);
  assert.ok(WORKSPACE_TOOLS_DEFAULT_WIDTH_PX >= 272);
  assert.equal(readWorkspaceToolsWidthPx(), WORKSPACE_TOOLS_DEFAULT_WIDTH_PX);
  assert.ok(readWorkspaceToolsWidthPx() <= computeWorkspaceToolsMaxWidthPx(1120));
});

test("computeDesignModeWorkspaceToolsWidthPx respects minimum and row bounds", () => {
  assert.equal(computeDesignModeWorkspaceToolsWidthPx(400), WORKSPACE_TOOLS_MIN_WIDTH_PX);
  assert.equal(computeDesignModeWorkspaceToolsWidthPx(1200), 700);
});
