import { test } from "vitest";
import assert from "node:assert/strict";

import { parsePullRequestBodyTaskListProgress } from "./pull-request-body-task-list.js";

test("parsePullRequestBodyTaskListProgress returns null when body is empty", () => {
  assert.equal(parsePullRequestBodyTaskListProgress(null), null);
  assert.equal(parsePullRequestBodyTaskListProgress(""), null);
  assert.equal(parsePullRequestBodyTaskListProgress("No tasks here"), null);
});

test("parsePullRequestBodyTaskListProgress counts checkboxes across entire body", () => {
  const body = [
    "## Summary",
    "- [ ] item in summary",
    "",
    "## Test plan",
    "- [x] done test",
    "- [ ] pending test",
    "",
    "## Checklist",
    "  - [X] nested done",
  ].join("\n");

  assert.deepEqual(parsePullRequestBodyTaskListProgress(body), {
    total: 4,
    completed: 2,
  });
});

test("parsePullRequestBodyTaskListProgress ignores checkboxes inside fenced code blocks", () => {
  const body = [
    "## Test plan",
    "- [x] real task",
    "",
    "```markdown",
    "- [ ] example in code block",
    "- [x] also ignored",
    "```",
    "",
    "- [ ] another real task",
  ].join("\n");

  assert.deepEqual(parsePullRequestBodyTaskListProgress(body), {
    total: 2,
    completed: 1,
  });
});
