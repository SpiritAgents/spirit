import assert from "node:assert/strict";
import { test } from "vitest";

import {
  JUMP_LIST_RECENT_LIMIT,
  TRAY_MORE_LIMIT,
  buildJumpListLaunchArgs,
  buildWindowsJumpListCategories,
  pickRecentSessions,
  pickRecentSessionsForJumpList,
  truncateJumpListTitle,
} from "../../src/lib/windows-jump-list-build.ts";

const sessionId = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

function session(id, displayName, modifiedAtUnixMs) {
  return {
    sessionId: id,
    displayName,
    modifiedAtUnixMs,
    workspaceRoot: "/workspace",
  };
}

test("pickRecentSessionsForJumpList sorts by modifiedAt desc and caps at five", () => {
  const sessions = [
    session(sessionId(100), "A", 100),
    session(sessionId(300), "B", 300),
    session(sessionId(200), "C", 200),
    session(sessionId(500), "D", 500),
    session(sessionId(400), "E", 400),
    session(sessionId(600), "F", 600),
    session(sessionId(50), "G", 50),
  ];
  const picked = pickRecentSessionsForJumpList(sessions);
  assert.equal(picked.length, JUMP_LIST_RECENT_LIMIT);
  assert.deepEqual(
    picked.map((item) => item.sessionId),
    [600, 500, 400, 300, 200].map(sessionId),
  );
});

test("pickRecentSessionsForJumpList skips in-memory debug sessions", () => {
  const picked = pickRecentSessionsForJumpList([
    session(sessionId(1), "Stored", 200),
    session("ephemeral://commit-message/1", "Debug", 400),
  ]);
  assert.deepEqual(
    picked.map((item) => item.sessionId),
    [sessionId(1)],
  );
});

test("pickRecentSessions respects custom limit for tray more menu", () => {
  const sessions = Array.from({ length: 12 }, (_, index) =>
    session(`s${index}`, `S${index}`, index + 1),
  );
  const picked = pickRecentSessions(sessions, TRAY_MORE_LIMIT);
  assert.equal(picked.length, TRAY_MORE_LIMIT);
  assert.equal(picked[0]?.sessionId, "s11");
  assert.equal(picked[9]?.sessionId, "s2");
});

test("buildJumpListLaunchArgs prefixes the dev main script", () => {
  assert.equal(buildJumpListLaunchArgs("--new-session"), "--new-session");
  assert.equal(
    buildJumpListLaunchArgs(
      `--session "${sessionId(1)}"`,
      "D:\\Spirit\\apps\\desktop\\electron\\main.ts",
    ),
    `"D:\\Spirit\\apps\\desktop\\electron\\main.ts" --session "${sessionId(1)}"`,
  );
});

test("buildWindowsJumpListCategories omits custom group when no sessions", () => {
  const categories = buildWindowsJumpListCategories({
    recentLabel: "Recent",
    newAgentLabel: "New Thread",
    sessions: [],
    execPath: "C:\\Spirit.exe",
    iconPath: "C:\\Spirit.ico",
  });
  assert.equal(categories.length, 1);
  assert.equal(categories[0]?.type, "tasks");
  assert.equal(categories[0]?.items[0]?.title, "New Thread");
  assert.equal(categories[0]?.items[0]?.args, "--new-session");
});

test("buildWindowsJumpListCategories builds recent custom group before tasks", () => {
  const categories = buildWindowsJumpListCategories({
    recentLabel: "Recent",
    newAgentLabel: "New Thread",
    sessions: [session(sessionId(1), "Chat One", 10), session(sessionId(2), "Chat Two", 20)],
    execPath: "C:\\Spirit.exe",
    iconPath: "C:\\Spirit.ico",
    devMainScript: "C:\\main.ts",
  });
  assert.equal(categories.length, 2);
  assert.equal(categories[0]?.type, "custom");
  assert.equal(categories[0]?.name, "Recent");
  assert.equal(categories[0]?.items.length, 2);
  assert.equal(categories[0]?.items[0]?.args, `"C:\\main.ts" --session "${sessionId(2)}"`);
  assert.equal(categories[0]?.items[1]?.args, `"C:\\main.ts" --session "${sessionId(1)}"`);
  assert.equal(categories[1]?.type, "tasks");
  assert.equal(categories[1]?.items[0]?.title, "New Thread");
  assert.equal(categories[1]?.items[0]?.args, '"C:\\main.ts" --new-session');
});

test("truncateJumpListTitle shortens long display names", () => {
  const long = "x".repeat(300);
  const truncated = truncateJumpListTitle(long, 20);
  assert.equal(truncated.length, 20);
  assert.match(truncated, /…$/u);
});

test("truncateJumpListTitle truncates by code points without splitting surrogate pairs", () => {
  const truncated = truncateJumpListTitle("🎉".repeat(30), 10);
  assert.equal(truncated, `${"🎉".repeat(9)}…`);
  assert.equal(truncated.isWellFormed(), true);
});
