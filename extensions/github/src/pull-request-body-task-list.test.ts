import { test } from "vitest";
import assert from "node:assert/strict";

import { parsePullRequestBodyTaskListProgress } from "./pull-request-body-task-list.js";

test("parsePullRequestBodyTaskListProgress counts checkboxes across sections and skips fenced examples", () => {
  const body = [
    "## Summary",
    "- [ ] item in summary",
    "",
    "## Test plan",
    "- [x] done test",
    "- [ ] pending test",
    "```markdown",
    "- [x] example",
    "```",
    "",
    "## Checklist",
    "  - [X] nested done",
  ].join("\n");

  assert.deepEqual(parsePullRequestBodyTaskListProgress(body), {
    total: 4,
    completed: 2,
  });
});
