import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "vitest";

import { executeReadFile } from "./fs-tools.js";

const byteLimit = 2 * 1024 * 1024;

async function readSlice(data: string | Buffer, offset?: number, limit?: number) {
  const workspaceRoot = await realpath(await mkdtemp(join(tmpdir(), "spirit-read-slice-")));
  try {
    const ctx = {
      workspaceRoot,
      spiritDataDir: join(workspaceRoot, ".spirit-data"),
      getModelCompatibilityProfile: undefined,
    };
    const path = join(workspaceRoot, "example.txt");
    await writeFile(path, data);
    const output = await executeReadFile(ctx, path, offset, limit);
    const { content, startLine, endLine, totalLines, truncated } = JSON.parse(output.summaryText);
    return { content, startLine, endLine, totalLines, truncated };
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

test("read_file normalizes CRLF across reads while counting skipped and trailing lines", async () => {
  // Both the initial sniff and the next stream chunk end with CR.
  const first = "x".repeat(8191);
  const second = "y".repeat(256 * 1024 - 2);
  const data = `${first}\r\n${second}\r\n\r\nlast\r\r\n`;
  assert.deepEqual(await readSlice(data, 2, 3), {
    content: `${second}\n\nlast\r`,
    startLine: 2,
    endLine: 4,
    totalLines: 5,
    truncated: true,
  });
  assert.deepEqual(await readSlice(data, 20), {
    content: "",
    startLine: 5,
    endLine: 5,
    totalLines: 5,
    truncated: false,
  });
});

test("read_file fits whole lines against the normalized UTF-8 byte count", async () => {
  const first = "x".repeat(byteLimit - 5);
  const output = await readSlice(`skip\n${first}\r\n🙂\r\nend`, 2);
  assert.equal(output.content, `${first}\n🙂`);
  assert.equal(output.endLine, 3);
  assert.equal(output.truncated, true);

  const invalid = Buffer.concat([Buffer.from("ok\r\n"), Buffer.alloc(byteLimit / 2, 0xff)]);
  assert.deepEqual(await readSlice(invalid), {
    content: "ok",
    startLine: 1,
    endLine: 1,
    totalLines: 2,
    truncated: true,
  });
});

test("read_file clamps past EOF and keeps a complete UTF-8 prefix of an oversized last line", async () => {
  const prefix = "a".repeat(byteLimit - 2);
  assert.deepEqual(await readSlice(`skip\n${prefix}🙂more`, 3), {
    content: prefix,
    startLine: 2,
    endLine: 2,
    totalLines: 2,
    truncated: true,
  });
});

test("read_file still rejects binary data beyond the requested range", async () => {
  await assert.rejects(readSlice("first\n" + "x".repeat(300_000) + "\0", 1, 1), /binary files/);
});
