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
  SESSION_TRANSCRIPT_FILE_NAME,
  transcriptSessionDirName,
} from "./transcript.js";

test("transcriptSessionDirName hashes keys so path flatten collisions stay distinct and bounded", () => {
  const left = transcriptSessionDirName("/a/b-c.json");
  const right = transcriptSessionDirName("/a-b/c.json");
  assert.notEqual(left, right);
  assert.match(left, /^[0-9a-f]{32}$/);
  assert.match(right, /^[0-9a-f]{32}$/);
  assert.equal(transcriptSessionDirName(undefined), "unknown");
  assert.equal(
    transcriptSessionDirName("/tmp/chat.json"),
    transcriptSessionDirName("/tmp/../tmp/chat.json"),
  );
});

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
      sessionKey: "session/1",
    });

    assert.equal(sessionDir, resolveTranscriptSessionDir(spiritDataDir, "session/1"));
    assert.equal(
      resolveSessionTranscriptFilePath(spiritDataDir, "session/1"),
      join(sessionDir, SESSION_TRANSCRIPT_FILE_NAME),
    );
    assert.equal(SESSION_TRANSCRIPT_FILE_NAME, "transcript.jsonl");
    const raw = await readFile(join(sessionDir, SESSION_TRANSCRIPT_FILE_NAME), "utf8");
    assert.equal(raw, `${JSON.stringify(user("hello\nworld"))}\n`);
  });
});

test("appendSession appends only the new tail as history grows", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, "grow");

    await writer.appendSession({ messages: [user("a")], sessionKey: "grow" });
    const afterFirst = await readFile(filePath, "utf8");
    await writer.appendSession({ messages: [user("a"), user("b")], sessionKey: "grow" });
    await writer.appendSession({ messages: [user("a"), user("b")], sessionKey: "grow" });

    const afterSecond = await readFile(filePath, "utf8");
    assert.ok(afterSecond.startsWith(afterFirst));
    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b"]);
  });
});

test("appendSession keeps pre-compaction messages and skips the retained tail", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, "compact");

    await writer.appendSession({
      messages: [user("a"), user("b"), user("c")],
      sessionKey: "compact",
    });
    await writer.appendSession({ messages: [user("c"), user("d")], sessionKey: "compact" });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c", "d"]);
  });
});

test("a new writer continues an existing transcript without duplicating lines", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, "restart");
    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a"), user("b")],
      sessionKey: "restart",
    });

    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("b"), user("c")],
      sessionKey: "restart",
    });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c"]);
  });
});

test("a partial last line left by a crash is dropped before the next append", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, "torn");
    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a")],
      sessionKey: "torn",
    });
    await appendFile(filePath, '{"role":"user","content":[{"type":"te', "utf8");

    await createSessionTranscriptWriter(spiritDataDir).appendSession({
      messages: [user("a"), user("b")],
      sessionKey: "torn",
    });

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b"]);
  });
});

test("concurrent appends are serialized", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, "queue");

    await Promise.all([
      writer.appendSession({ messages: [user("a")], sessionKey: "queue" }),
      writer.appendSession({ messages: [user("a"), user("b")], sessionKey: "queue" }),
      writer.appendSession({ messages: [user("a"), user("b"), user("c")], sessionKey: "queue" }),
    ]);

    assert.deepEqual(await readTranscriptTexts(filePath), ["a", "b", "c"]);
  });
});

test("appendSubagent writes under transcripts/{sessionKey}/subagents/", async () => {
  await withDataDir(async (spiritDataDir) => {
    const filePath = await createSessionTranscriptWriter(spiritDataDir).appendSubagent({
      messages: [user("sub task")],
      sessionKey: "sess-1",
      subagentSessionId: "subagent-1",
    });

    assert.equal(
      filePath,
      resolveSubagentTranscriptFilePath(spiritDataDir, "sess-1", "subagent-1"),
    );
    assert.ok(filePath.endsWith(join("subagents", "subagent-1.jsonl")));
    assert.deepEqual(await readTranscriptTexts(filePath), ["sub task"]);
  });
});
