import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

import type { SessionTranscriptMessage } from "@spiritagent/agent-core";

import { createSessionTranscriptWriter, resolveSessionTranscriptFilePath } from "./transcript.js";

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

test("appendSession avoids re-serializing cached messages while detecting in-place mutations", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir);
    const filePath = resolveSessionTranscriptFilePath(spiritDataDir, SESSION_ID);
    const msgA = user("alpha");
    const msgB = user("beta");
    const msgC = user("gamma");

    await writer.appendSession({ messages: [msgA, msgB], sessionId: SESSION_ID });

    const stringifySpy = vi.spyOn(JSON, "stringify");
    try {
      await writer.appendSession({ messages: [msgA, msgB, msgC], sessionId: SESSION_ID });
      // Only msgC should be serialized; msgA and msgB hit the cached { line, key }.
      assert.equal(stringifySpy.mock.calls.length, 1);
    } finally {
      stringifySpy.mockRestore();
    }
    assert.deepEqual(await readTranscriptTexts(filePath), ["alpha", "beta", "gamma"]);

    // In-place mutation of a cached message invalidates its snapshot and appends cleanly.
    if (Array.isArray(msgC.content) && msgC.content[0]?.type === "text") {
      msgC.content[0].text = "gamma-edited";
    }
    await writer.appendSession({ messages: [msgA, msgB, msgC], sessionId: SESSION_ID });
    assert.deepEqual(await readTranscriptTexts(filePath), [
      "alpha",
      "beta",
      "gamma",
      "alpha",
      "beta",
      "gamma-edited",
    ]);
  });
});

test("evictSession and maxCachedSessions bound memory without duplicating lines on resume", async () => {
  await withDataDir(async (spiritDataDir) => {
    const writer = createSessionTranscriptWriter(spiritDataDir, { maxCachedSessions: 2 });
    const id1 = "11111111-1111-4111-8111-111111111111";
    const id2 = "22222222-2222-4222-8222-222222222222";
    const id3 = "33333333-3333-4333-8333-333333333333";

    await writer.appendSession({ messages: [user("one")], sessionId: id1 });
    await writer.appendSession({ messages: [user("two")], sessionId: id2 });
    // Evicts id1 from LRU cache.
    await writer.appendSession({ messages: [user("three")], sessionId: id3 });
    // Explicitly evict id2 while idle and id3 while an append is in flight.
    writer.evictSession(id2);
    const inFlight = writer.appendSession({
      messages: [user("three"), user("three-b")],
      sessionId: id3,
    });
    writer.evictSession(id3);
    await inFlight;

    // Resuming any evicted session reads existing keys from disk and appends only unseen tail.
    await writer.appendSession({ messages: [user("one"), user("one-b")], sessionId: id1 });
    await writer.appendSession({ messages: [user("two"), user("two-b")], sessionId: id2 });
    await writer.appendSession({
      messages: [user("three"), user("three-b"), user("three-c")],
      sessionId: id3,
    });

    assert.deepEqual(
      await readTranscriptTexts(resolveSessionTranscriptFilePath(spiritDataDir, id1)),
      ["one", "one-b"],
    );
    assert.deepEqual(
      await readTranscriptTexts(resolveSessionTranscriptFilePath(spiritDataDir, id2)),
      ["two", "two-b"],
    );
    assert.deepEqual(
      await readTranscriptTexts(resolveSessionTranscriptFilePath(spiritDataDir, id3)),
      ["three", "three-b", "three-c"],
    );
  });
});
