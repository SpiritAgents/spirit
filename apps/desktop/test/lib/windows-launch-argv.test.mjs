import assert from "node:assert/strict";
import { product } from "@spiritagent/product";
import { test } from "vitest";

import {
  parseJumpListSessionId,
  parseSpiritProtocolUrl,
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

test("parseSpiritProtocolUrl parses supported product deep-link routes", () => {
  const scheme = product.urlProtocol;
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://`), { kind: "focus" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://focus`), { kind: "focus" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://open`), { kind: "focus" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://new-session`), { kind: "new-session" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://new`), { kind: "new-session" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}:///new-session`), { kind: "new-session" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://settings`), { kind: "open-settings" });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://session/${sessionId}`), {
    kind: "open-session",
    sessionId,
  });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://sessions/${sessionId}`), {
    kind: "open-session",
    sessionId,
  });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://open-session/${sessionId}`), {
    kind: "open-session",
    sessionId,
  });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}://session?id=${sessionId}`), {
    kind: "open-session",
    sessionId,
  });
  assert.deepEqual(parseSpiritProtocolUrl(`${scheme}:///session/${sessionId}`), {
    kind: "open-session",
    sessionId,
  });
  assert.deepEqual(parseSpiritProtocolUrl(`spirit-dev://session/${sessionId}`, "spirit-dev"), {
    kind: "open-session",
    sessionId,
  });
});

test("parseSpiritProtocolUrl rejects mismatched schemes, internal hosts, and invalid session IDs", () => {
  const scheme = product.urlProtocol;
  for (const invalid of [
    "",
    "not a url",
    "https://example.com/new-session",
    "file:///etc/passwd",
    `other://session/${sessionId}`,
    `${scheme}://extension-ui/page-runtime.js`,
    `${scheme}://generated/image/test.png`,
    `${scheme}://mcp-app/sandbox`,
    `${scheme}:///extension-ui/view`,
    `${scheme}://session/not-a-uuid`,
    `${scheme}://session/${sessionId}/extra`,
    `${scheme}://session/..%2F${sessionId}`,
    `${scheme}://unknown-command`,
    `${scheme}://new-session/extra`,
  ]) {
    assert.equal(parseSpiritProtocolUrl(invalid), null, invalid);
  }
});

test("parseWindowsLaunchArgv parses product deep-link URLs from argv", () => {
  const scheme = product.urlProtocol;
  assert.deepEqual(
    parseWindowsLaunchArgv([
      "Spirit.exe",
      "--allow-file-access-from-files",
      `${scheme}://session/${sessionId}`,
    ]),
    { kind: "open-session", sessionId },
  );
  assert.deepEqual(parseWindowsLaunchArgv(["Spirit.exe", `${scheme}://new-session`]), {
    kind: "new-session",
  });
  assert.deepEqual(parseWindowsLaunchArgv(["Spirit.exe", `${scheme}://settings`]), {
    kind: "open-settings",
  });
  assert.equal(
    parseWindowsLaunchArgv(["Spirit.exe", `${scheme}://extension-ui/page-runtime.js`]),
    null,
  );
});
