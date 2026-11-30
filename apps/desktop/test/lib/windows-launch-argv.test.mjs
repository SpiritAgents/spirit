import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildJumpListNewSessionLaunchArgs,
  buildJumpListSessionLaunchArgs,
  parseJumpListSessionId,
  parseWindowsLaunchArgv,
} from "../../src/lib/windows-launch-argv.ts";

const sessionId = "00000000-0000-4000-8000-000000000001";

test("parseWindowsLaunchArgv reads --new-session", () => {
  assert.deepEqual(parseWindowsLaunchArgv(["Spirit.exe", "--new-session"]), {
    kind: "new-session",
  });
});

test("parseWindowsLaunchArgv reads --session followed by a session ID", () => {
  assert.deepEqual(parseWindowsLaunchArgv(["Spirit.exe", "--session", sessionId]), {
    kind: "open-session",
    sessionId,
  });
});

test("parseWindowsLaunchArgv rejects --session=", () => {
  assert.equal(parseWindowsLaunchArgv(["Spirit.exe", `--session=${sessionId}`]), null);
  assert.equal(parseWindowsLaunchArgv(["Spirit.exe", "--session="]), null);
});

test("parseWindowsLaunchArgv rejects --open-session", () => {
  assert.equal(parseWindowsLaunchArgv(["Spirit.exe", "--open-session", sessionId]), null);
});

test("parseWindowsLaunchArgv rejects session values that are not a session ID", () => {
  for (const value of [
    `../${sessionId}`,
    `C:\\Users\\me\\${sessionId}`,
    `sessions/${sessionId}`,
    "chat-1700000000.json",
    "ephemeral://commit-message/1",
    "--new-session",
  ]) {
    assert.equal(parseWindowsLaunchArgv(["Spirit.exe", "--session", value]), null, value);
  }
  assert.equal(parseWindowsLaunchArgv(["Spirit.exe", "--session"]), null);
});

test("parseJumpListSessionId accepts only a session ID", () => {
  assert.equal(parseJumpListSessionId(` ${sessionId} `), sessionId);
  assert.equal(parseJumpListSessionId(sessionId.toUpperCase().replace("0", "G")), null);
  assert.equal(parseJumpListSessionId(`${sessionId}.json`), null);
  assert.equal(parseJumpListSessionId(""), null);
});

test("buildJumpList launch args use a spaced --session flag", () => {
  assert.equal(buildJumpListNewSessionLaunchArgs(), "--new-session");
  assert.equal(buildJumpListSessionLaunchArgs(sessionId), `--session "${sessionId}"`);
});
