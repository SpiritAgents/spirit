import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import type { SessionTranscriptMessage } from "@spiritagent/agent-core";

import {
  createSessionTranscriptWriter,
  resolveSessionTranscriptFilePath,
  resolveSubagentTranscriptFilePath,
  resolveTranscriptSessionDir,
} from "./transcript.js";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function user(text: string): SessionTranscriptMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

async function readTranscriptTexts(filePath: string): Promise<string[]> {
  const text = await readFile(filePath, "utf8");
  assert.ok(text.endsWith("\n"));
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const message = JSON.parse(line) as SessionTranscriptMessage;
      return message.content[0]?.type === "text" ? message.content[0].text : "";
    });
}

async function withDataDir(run: (spiritDataDir: string) => Promise<void>): Promise<void> {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-transcript-"));
  try {
    await run(spiritDataDir);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
}

test("appendSession writes one JSON line per message and returns the transcript directory", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const sessionDir = await writer.appendSession({
      messages: [user("hello\nworld")],
      sessionId: SESSION_ID,
    });

    assert.equal(sessionDir, resolveTranscriptSessionDir(spiritDataDir, SESSION_ID));
    assert.equal(
      resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID),
      join(sessionDir, "transcript.jsonl"),
    );
    assert.equal(sessionDir, join(spiritDataDir, "sessions", SESSION_ID));
    const raw = await readFile(join(sessionDir, "transcript.jsonl"), "utf8");
    assert.equal(raw, `${JSON.stringify(user("hello\nworld"))}\n`);
  });
});

test("appendSession appends only the new tail as history grows", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);

    await writer.appendSession({ messages: [user("a")], sessionId: SESSION_ID });
    const afterFirst = await readFile(filePath, "utf8");
    await writer.appendSession({ messages: [user("a"), user("b")], sessionId: SESSION_ID });
    await writer.appendSession({ messages: [user("a"), user("b")], sessionId: SESSION_ID });

    const afterSecond = await readFile(filePath, "utf8");
    assert.ok(afterSecond.startsWith(afterFirst));
    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b"]);
  });
});

test("appendSession keeps pre-compaction messages and skips the retained tail", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);

    await writer.appendSession({
      messages: [user("a"), user("b"), user("c")],
      sessionId: SESSION_ID,
    });
    await writer.appendSession({ messages: [user("c"), user("d")], sessionId: SESSION_ID });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c", "d"]);
  });
});

test("a new writer continues an existing transcript without duplicating lines", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);
    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a"), user("b")],
      sessionId: SESSION_ID,
    });

    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("b"), user("c")],
      sessionId: SESSION_ID,
    });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c"]);
  });
});

test("a partial last line left by a crash is dropped before the next append", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);
    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a")],
      sessionId: SESSION_ID,
    });
    await appendFile(filePath, '{"role":"user","content":[{"type":"te', "utf8");

    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a"), user("b")],
      sessionId: SESSION_ID,
    });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b"]);
  });
});

test("concurrent appends are serialized", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);

    await Promise.all([
      writer.appendSession({ messages: [user("a")], sessionId: SESSION_ID }),
      writer.appendSession({ messages: [user("a"), user("b")], sessionId: SESSION_ID }),
      writer.appendSession({ messages: [user("a"), user("b"), user("c")], sessionId: SESSION_ID }),
    ]);

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c"]);
  });
});

test("appendSubagent writes under the session's subagents directory", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = await createSessionTranscriptWriter(spiritDataDir).appendSubagent({
      messages: [user("sub task")],
      sessionId: SESSION_ID,
      subagentSessionId: "subagent-1",
    });

    assert.equal(
      filePath,
      resolveSubagentTranscriptFilePath(spiritDataDir, SESSION_ID, "subagent-1"),
    );
    assert.ok(filePath.endsWith(join("subagents", "subagent-1.jsonl")));
    assert.deepEqual(await readTranscriptTexts(filePath), ["sub task"]);
  });
});
