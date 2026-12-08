import assert from "node:assert/strict";
import { test } from "vitest";

import { substituteTaskVariables, type TaskVariableContext } from "./variables.js";

const CONTEXT: TaskVariableContext = {
  workspaceFolder: "/ws/app",
  cwd: "/ws/app",
  userHome: "/home/user",
  env: { TOKEN: "abc" },
  pathSeparator: "/",
};

test("derives workspaceFolderBasename from both POSIX and Windows separator styles", () => {
  assert.equal(substituteTaskVariables("${workspaceFolderBasename}", CONTEXT), "app");
  assert.equal(
    substituteTaskVariables("${workspaceFolderBasename}", {
      ...CONTEXT,
      workspaceFolder: "C:\\ws\\app",
      pathSeparator: "\\",
    }),
    "app",
  );
  assert.equal(substituteTaskVariables("a${/}b", { ...CONTEXT, pathSeparator: "\\" }), "a\\b");
});

test("handles missing env vars and absent workspaceFolder safely", () => {
  assert.equal(substituteTaskVariables("[${env:MISSING}]", CONTEXT), "[]");
  const context: TaskVariableContext = {
    cwd: "/tmp",
    userHome: "/home/user",
    env: {},
    pathSeparator: "/",
  };
  assert.equal(substituteTaskVariables("${workspaceFolder}/x", context), "${workspaceFolder}/x");
});
