import assert from "node:assert/strict";
import { test } from "node:test";
import { conventionalSpacingErrors } from "./check-commit-msg.mjs";

test("reports missing subject and scope separators independently and together", () => {
  const colon = conventionalSpacingErrors("feat:add support");
  const comma = conventionalSpacingErrors("feat(desktop,agent-core): add support");
  assert.equal(colon.length, 1);
  assert.equal(comma.length, 1);
  assert.notDeepEqual(colon, comma);
  assert.deepEqual(conventionalSpacingErrors("feat(desktop,agent-core):add support"), [...colon, ...comma]);
});

test("allows valid spacing and subjects outside the conventional format", () => {
  for (const subject of [
    "feat: add support",
    "feat(desktop, agent-core): add support",
    "feat(desktop)!: change defaults",
    "Merge branch 'feat/git-hooks'",
    'Revert "feat: add support"',
    "WIP on the hook path",
  ]) {
    assert.deepEqual(conventionalSpacingErrors(subject), [], subject);
  }
});
