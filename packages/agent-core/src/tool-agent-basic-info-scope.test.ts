import assert from "node:assert/strict";
import { test } from "vitest";

import {
  patchBasicInfoWorkspaceRootInMessages,
  patchBasicInfoWorkspaceRootInSystemText,
} from "./tool-agent.js";

test("patchBasicInfoWorkspaceRootInMessages rewrites Current workspace line", () => {
  const messages = [
    {
      role: "system",
      content: [
        "<basic_info>",
        "Basic information",
        "",
        "Current workspace:",
        "- D:\\\\Spirit",
        "",
        "Current terminal:",
        "- powershell",
        "</basic_info>",
      ].join("\n"),
    },
  ];

  const patched = patchBasicInfoWorkspaceRootInMessages(
    messages,
    "D:\\Spirit.worktrees\\spirit-read-readme",
  );

  assert.match(
    String((patched[0] as { content: string }).content),
    /Current workspace:\n- D:\\Spirit\.worktrees\\spirit-read-readme/,
  );
});

test("patchBasicInfoWorkspaceRootInSystemText handles CRLF workspace lines", () => {
  const content = [
    "<basic_info>",
    "Basic information",
    "",
    "Current workspace:",
    "- D:\\Spirit",
    "</basic_info>",
  ].join("\r\n");
  const patched = patchBasicInfoWorkspaceRootInSystemText(
    content,
    "D:\\Spirit.worktrees\\spirit-read-readme",
  );
  assert.match(patched, /Current workspace:\r?\n- D:\\Spirit\.worktrees\\spirit-read-readme/);
});
