import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  new URL("../src/components/workspace-git-preview-tab.tsx", import.meta.url),
  "utf8",
);

test("WorkspaceGitPreviewTab removes previewNoop and cursor-pointer dead buttons", () => {
  assert.doesNotMatch(source, /previewNoop/u);
  assert.doesNotMatch(source, /cursor-pointer/u);

  const buttons = source.match(/<button\b[\s\S]*?>/gu) ?? [];
  assert.equal(buttons.length, 2, "only the two preview toolbar actions remain as buttons");
  for (const buttonTag of buttons) {
    assert.match(buttonTag, /\bdisabled\b/u);
    assert.doesNotMatch(buttonTag, /\bonClick=/u);
  }
});
