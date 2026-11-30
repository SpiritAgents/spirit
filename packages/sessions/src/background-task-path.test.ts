import { expect, it } from "vitest";
import { backgroundTaskOutputKind } from "./background-task-path.js";

it("recognizes only typed background output filenames on both path formats", () => {
  expect(backgroundTaskOutputKind("/data/tasks/shell-task_012345abcdef.log")).toBe("shell");
  expect(backgroundTaskOutputKind("C:\\data\\tasks\\subagent-task_012345abcdef.md")).toBe(
    "subagent",
  );
  for (const file of [
    "/data/shell-task_012345abcdef.log",
    "/data/tasks/subagent-task_012345abcdef.log",
    "/data/tasks/task_012345abcdef.json",
    "/data/tool-outputs/shell-task_012345abcdef.log",
    "/data/tasks/shell-task_012345abcdef.log/other",
  ])
    expect(backgroundTaskOutputKind(file)).toBeUndefined();
});
