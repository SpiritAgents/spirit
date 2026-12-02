import { expect, it } from "vitest";
import { backgroundTaskOutputKind } from "./background-task-path.js";

it("recognizes only typed background output filenames on both path formats", () => {
  expect(backgroundTaskOutputKind("/data/tasks/execute-task_012345abcdef.log")).toBe("execute");
  expect(backgroundTaskOutputKind("C:\\data\\tasks\\execute-task_012345abcdef.log")).toBe(
    "execute",
  );
  for (const file of [
    "/data/execute-task_012345abcdef.log",
    "/data/tasks/execute-task_012345abcdef.md",
    "/data/tasks/shell-task_012345abcdef.log",
    "/data/tasks/subagent-task_012345abcdef.md",
    "/data/tasks/task_012345abcdef.json",
    "/data/tool-outputs/execute-task_012345abcdef.log",
    "/data/tasks/execute-task_012345abcdef.log/other",
  ])
    expect(backgroundTaskOutputKind(file)).toBeUndefined();
});
