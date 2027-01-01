import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test, vi } from "vitest";

import { executeReadFile } from "./fs-tools.js";

type AfterSecondRead = "truncation" | "read failure";
let appendBeforeOpen:
  | { path: string; text: string; afterSecondRead: AfterSecondRead | undefined }
  | undefined;

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof fs.open = async (path, flags, mode) => {
    if (!appendBeforeOpen || path !== appendBeforeOpen.path) return fs.open(path, flags, mode);
    const { text, afterSecondRead } = appendBeforeOpen;
    await fs.appendFile(path, text);
    const handle = await fs.open(path, flags, mode);
    if (afterSecondRead) {
      const read = handle.read.bind(handle);
      let reads = 0;
      vi.spyOn(handle, "read").mockImplementation(async (...args) => {
        reads += 1;
        if (reads === 3 && afterSecondRead === "read failure") throw new Error("EIO");
        const result = await read(...args);
        if (reads === 2 && afterSecondRead === "truncation") await fs.truncate(path, 1);
        return result;
      });
    }
    return handle;
  };
  return { ...fs, open };
});

async function readAfterAppend(
  initial: string,
  text: string,
  offset = 1,
  afterSecondRead?: AfterSecondRead,
) {
  const root = await mkdtemp(join(tmpdir(), "spirit-read-prefix-"));
  const path = join(root, "note.txt");
  const ctx = { workspaceRoot: root, spiritDataDir: root, getModelCompatibilityProfile: undefined };
  const target = { canonicalPath: path, generated: false };
  try {
    await writeFile(path, initial);
    appendBeforeOpen = { path, text, afterSecondRead };
    const output = await executeReadFile(ctx, target, offset, 1);
    return JSON.parse(output.summaryText);
  } finally {
    appendBeforeOpen = undefined;
    await rm(root, { recursive: true, force: true });
  }
}

test("read_file checks for text and binary data appended after stat", async () => {
  const slice = await readAfterAppend("first\r", "\nsecond\nthird", 2);
  assert.equal(slice.content, "second");
  assert.equal(slice.totalLines, 3);
  assert.equal(slice.truncated, true);
  await assert.rejects(readAfterAppend("a", "\0"), /binary files/u);
});

test("read_file counts an appended newline even if the file shrinks after reading it", async () => {
  const slice = await readAfterAppend("a", "\n", 1, "truncation");
  assert.equal(slice.content, "a");
  assert.equal(slice.totalLines, 2);
  assert.equal(slice.truncated, true);
});

test.each(["truncation", "read failure"] as const)(
  "read_file rejects an appended NUL before a later %s",
  async (action) => {
    await assert.rejects(readAfterAppend("a", "\0", 1, action), /binary files/u);
  },
);
