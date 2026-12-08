import assert from "node:assert/strict";
import { test } from "vitest";

import {
  resolveComposerChipNavigate,
  resolveSessionIdFromTranscript,
} from "../../src/lib/composer-chip-navigation.ts";

function env(overrides = {}) {
  return {
    tabs: [],
    supportsBrowserTabs: true,
    sessions: [],
    skills: [],
    workspaceRoot: "/tmp/workspace",
    ...overrides,
  };
}

test("closed tracked files tab falls back to same-path tab or new reveal", () => {
  const tabs = [
    { id: "files-2", kind: "built-in", builtInKind: "files", filesWorkspacePath: "src/a.ts" },
  ];
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "workspaceFile", path: "src/a.ts", sourceTabId: "files-1" },
      env({ tabs }),
    ),
    {
      navigable: true,
      action: { type: "reveal-workspace-path", relativePath: "src/a.ts", tabId: "files-2" },
    },
  );
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "workspaceFile", path: "src/b.ts", sourceTabId: "files-1" },
      env({ tabs }),
    ),
    { navigable: true, action: { type: "reveal-workspace-path", relativePath: "src/b.ts" } },
  );
});

test("plan-flagged file chips open the Plan tab regardless of runtime plan state", () => {
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "workspaceFile", path: "plans/test.md", isPlan: true },
      env(),
    ),
    { navigable: true, action: { type: "open-plan" } },
  );
  // Without the flag the same path is an ordinary file reference.
  const decision = resolveComposerChipNavigate(
    { kind: "workspaceFile", path: "plans/test.md" },
    env(),
  );
  assert.deepEqual(decision, {
    navigable: true,
    action: { type: "reveal-workspace-path", relativePath: "plans/test.md" },
  });
});

test("PR chips route their URL and source tab through the generic extension dispatcher", () => {
  const target = {
    kind: "prDiff",
    prUrl: "https://example.test/project/pull/100",
    sourceTabId: "extension-1",
  };
  assert.deepEqual(resolveComposerChipNavigate(target, env()), {
    navigable: true,
    action: { type: "open-url", url: target.prUrl, sourceTabId: target.sourceTabId },
  });
  assert.equal(
    resolveComposerChipNavigate(target, env({ supportsBrowserTabs: false })).navigable,
    false,
  );
  assert.equal(
    resolveComposerChipNavigate({ ...target, prUrl: "file:///private/data" }, env()).navigable,
    false,
  );
});

test("browser element chips route their pageUrl and source tab through open-url", () => {
  const target = {
    kind: "element",
    pageUrl: "http://127.0.0.1:3000/dashboard",
    sourceTabId: "browser-ext-1",
  };
  assert.deepEqual(resolveComposerChipNavigate(target, env()), {
    navigable: true,
    action: { type: "open-url", url: target.pageUrl, sourceTabId: target.sourceTabId },
  });
  assert.equal(
    resolveComposerChipNavigate(target, env({ supportsBrowserTabs: false })).navigable,
    false,
  );
  assert.equal(
    resolveComposerChipNavigate({ ...target, pageUrl: "javascript:alert(1)" }, env()).navigable,
    false,
  );
});

test("session chips require a transcriptPath match in the session list", () => {
  const sessions = [
    { sessionId: "session-1", transcriptPath: "/tmp/transcripts/a/transcript.json" },
  ];
  assert.equal(
    resolveSessionIdFromTranscript(sessions, "/tmp/transcripts/a/transcript.json"),
    "session-1",
  );
  assert.equal(
    resolveComposerChipNavigate(
      { kind: "sessionReference", transcriptPath: "/missing.json" },
      env(),
    ).navigable,
    false,
  );
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "sessionReference", transcriptPath: "/tmp/transcripts/a/transcript.json" },
      env({ sessions }),
    ),
    { navigable: true, action: { type: "open-session", sessionId: "session-1" } },
  );
});

test("skill chips open workspace-relative SKILL.md or an external user path", () => {
  assert.equal(
    resolveComposerChipNavigate({ kind: "skill", alias: "/missing" }, env()).navigable,
    false,
  );
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "skill", alias: "/demo" },
      env({
        skills: [{ name: "demo", path: "/tmp/workspace/.spirit/skills/demo/SKILL.md" }],
      }),
    ),
    {
      navigable: true,
      action: {
        type: "reveal-workspace-path",
        relativePath: ".spirit/skills/demo/SKILL.md",
      },
    },
  );
  assert.deepEqual(
    resolveComposerChipNavigate(
      { kind: "skill", alias: "/home" },
      env({
        skills: [{ name: "home", path: "/Users/me/.spirit/skills/home/SKILL.md" }],
      }),
    ),
    {
      navigable: true,
      action: {
        type: "open-external-file",
        absolutePath: "/Users/me/.spirit/skills/home/SKILL.md",
      },
    },
  );
});

test("ordinary session quotes are not navigable when the target session is unknown", () => {
  assert.equal(
    resolveComposerChipNavigate(
      {
        kind: "messageQuote",
        quoteSessionId: "session-missing",
        quoteMessageId: 7,
        quoteOrigin: "session",
      },
      env({ knownSessionIds: new Set(["session-other"]) }),
    ).navigable,
    false,
  );
});

test("closed side-chat quotes stay navigable so the pane can be reopened", () => {
  const sideChatSessionId = "44444444-4444-4444-8444-444444444444";
  assert.deepEqual(
    resolveComposerChipNavigate(
      {
        kind: "messageQuote",
        quoteSessionId: sideChatSessionId,
        quoteMessageId: 7,
        quoteOrigin: "side-chat",
      },
      env({ knownSessionIds: new Set(["session-main"]) }),
    ),
    {
      navigable: true,
      action: {
        type: "scroll-quote",
        sessionId: sideChatSessionId,
        messageId: 7,
        origin: "side-chat",
      },
    },
  );
});

test("quote chips are not navigable when the loaded session no longer has the message", () => {
  const sessionId = "session-1";
  assert.equal(
    resolveComposerChipNavigate(
      { kind: "messageQuote", quoteSessionId: sessionId, quoteMessageId: 99 },
      env({
        loadedMessageIdsBySessionId: new Map([[sessionId, new Set([7])]]),
      }),
    ).navigable,
    false,
  );
});
