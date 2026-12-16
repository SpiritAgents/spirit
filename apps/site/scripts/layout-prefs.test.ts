import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("WorkspaceToolsDock initializes viewport max width deterministically for SSR", () => {
  const layoutPrefs = readFileSync(new URL("../src/lib/layout-prefs.ts", import.meta.url), "utf8");
  const panelSource = readFileSync(
    new URL("../src/components/workspace-tools-panel.tsx", import.meta.url),
    "utf8",
  );

  assert.match(layoutPrefs, /export const WORKSPACE_TOOLS_DEFAULT_VIEWPORT_WIDTH_PX = 1200;/);
  assert.match(
    panelSource,
    /computeWorkspaceToolsMaxWidthPx\(WORKSPACE_TOOLS_DEFAULT_VIEWPORT_WIDTH_PX\)/,
  );
  assert.match(
    panelSource,
    /useSyncExternalStore\([\s\S]*?computeWorkspaceToolsMaxWidthPx,\s*getServerWorkspaceToolsMaxWidthPx,?\s*\)/,
  );
  assert.doesNotMatch(panelSource, /useState\(computeWorkspaceToolsMaxWidthPx\)/);
  assert.match(panelSource, /window\.addEventListener\("resize"/);
});
