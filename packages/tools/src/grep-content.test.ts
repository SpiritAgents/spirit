import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";

import {
  GREP_TOOL_MAX_MATCHES,
  runGrepContentSearch,
  type FormatGrepToolOutputOptions,
  type GrepToolJsonOutput,
} from "./ripgrep-search.js";
import { executeSearchFiles, type SearchFilesOptions } from "./search-tools.js";

async function workspace(text: string) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-grep-content-"));
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }));
  await writeFile(join(workspaceRoot, "sample.txt"), text);
  await writeFile(join(workspaceRoot, "hidden.txt"), "hit\n".repeat(12));
  return async (options: SearchFilesOptions) => {
    const result = JSON.parse(
      await executeSearchFiles(
        { workspaceRoot },
        "hit",
        () => (file) => file === "hidden.txt",
        options,
      ),
    ) as GrepToolJsonOutput;
    assert.equal(result.mode, "content");
    return result;
  };
}

test("grep pages visible matches and keeps just the adjoining context at each edge", async () => {
  const grep = await workspace(
    ["hit 1", "too early", "gap", "before", "hit 2", "after", "gap", "too late", "hit 3"].join(
      "\n",
    ),
  );
  assert.deepEqual(await grep({ offset: 1, headLimit: 1, contextLines: 1, lineNumbers: false }), {
    mode: "content",
    matches: [
      { file: "sample.txt", text: "before", kind: "context" },
      { file: "sample.txt", text: "hit 2", kind: "match" },
      { file: "sample.txt", text: "after", kind: "context" },
    ],
    totalMatches: 3,
    offset: 1,
    truncated: true,
    nextOffset: 2,
  });
  assert.deepEqual(await grep({ offset: 3, contextLines: 1 }), {
    mode: "content",
    matches: [],
    totalMatches: 3,
    offset: 3,
    truncated: false,
  });
});

test("grep counts context toward the internal limit even on the last page", async () => {
  const hits = GREP_TOOL_MAX_MATCHES / 2;
  const grep = await workspace("before\nhit hit\n".repeat(hits + 1));
  assert.deepEqual(await grep({ offset: hits - 1, beforeContext: 1, headLimit: 1 }), {
    mode: "content",
    matches: [
      { file: "sample.txt", line: GREP_TOOL_MAX_MATCHES - 1, text: "before", kind: "context" },
      { file: "sample.txt", line: GREP_TOOL_MAX_MATCHES, text: "hit hit", kind: "match" },
    ],
    totalMatches: hits,
    offset: hits - 1,
    truncated: true,
    internalLimitHit: true,
  });
});

test("grep groups complete files before paging direct calls with file output options", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "spirit-grep-files-"));
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }));
  for (const name of ["first.txt", "second.txt"]) {
    await writeFile(join(workspaceRoot, name), "hit\nhit\n");
  }

  for (const mode of ["count_matches", "files_with_matches"] as const) {
    const options: FormatGrepToolOutputOptions = { mode, offset: 1, headLimit: 1 };
    const pending = runGrepContentSearch({ workspaceRoot, query: "hit" }, options);
    options.mode = "content";
    options.offset = 0;
    const page = JSON.parse(await pending) as GrepToolJsonOutput;
    assert.ok(page.mode === mode);
    assert.equal(page.totalFiles, 2);
    assert.equal(page.offset, 1);
    if (page.mode === "files_with_matches") {
      assert.equal(page.files.length, 1);
    } else {
      assert.equal(page.counts.length, 1);
      assert.equal(page.counts[0]!.count, 2);
    }
  }
});
