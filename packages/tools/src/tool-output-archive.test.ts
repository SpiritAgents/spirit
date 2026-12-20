import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { persistToolOutputArchive } from "./tool-output-archive.js";

test("persistToolOutputArchive writes session-scoped archive with header", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-tool-output-archive-"));

  try {
    const filePath = await persistToolOutputArchive(spiritDataDir, {
      sessionId: "sess/one",
      toolCallId: "call_123",
      content: "full tool output body",
    });

    assert.match(filePath, /sessions[\\/]sess-one[\\/]tool-outputs[\\/]call_123\.txt$/u);
    const body = await readFile(filePath, "utf8");
    assert.match(body, /^# spirit-tool-output-archive/u);
    assert.match(body, /# tool_call_id: call_123/u);
    assert.match(body, /# archived_at_unix_ms: \d+/u);
    assert.match(body, /---\nfull tool output body/u);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("persistToolOutputArchive overwrites the same tool call archive path", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-tool-output-archive-overwrite-"));

  try {
    const firstPath = await persistToolOutputArchive(spiritDataDir, {
      sessionId: "sess",
      toolCallId: "call_a",
      content: "first",
    });
    const secondPath = await persistToolOutputArchive(spiritDataDir, {
      sessionId: "sess",
      toolCallId: "call_a",
      content: "second",
    });

    assert.equal(firstPath, secondPath);
    const body = await readFile(secondPath, "utf8");
    assert.match(body, /second/u);
    assert.doesNotMatch(body, /\nfirst$/u);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("persistToolOutputArchive recreates a memoized directory if removed externally", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-tool-output-archive-recreate-"));

  try {
    const firstPath = await persistToolOutputArchive(spiritDataDir, {
      sessionId: "recreate-sess",
      toolCallId: "call_1",
      content: "before delete",
    });
    await rm(spiritDataDir, { recursive: true, force: true });

    const secondPath = await persistToolOutputArchive(spiritDataDir, {
      sessionId: "recreate-sess",
      toolCallId: "call_2",
      content: "after delete",
    });
    assert.notEqual(firstPath, secondPath);
    assert.match(await readFile(secondPath, "utf8"), /after delete/u);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
