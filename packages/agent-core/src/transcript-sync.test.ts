import assert from "node:assert/strict";
import { test } from "vitest";

import { transcriptAppendStart } from "./transcript-sync.js";

test("transcriptAppendStart appends everything to an empty transcript", () => {
  assert.equal(transcriptAppendStart([], ["a", "b"]), 0);
});

test("transcriptAppendStart appends only the new tail while history grows", () => {
  assert.equal(transcriptAppendStart(["a"], ["a", "b"]), 1);
  assert.equal(transcriptAppendStart(["a", "b"], ["a", "b"]), 2);
});

test("transcriptAppendStart appends a fully new post-compaction history once", () => {
  assert.equal(transcriptAppendStart(["a", "b"], ["c"]), 0);
  assert.equal(transcriptAppendStart(["a", "b", "c"], ["c"]), 1);
});

test("transcriptAppendStart skips the tail a compaction retained", () => {
  assert.equal(transcriptAppendStart(["a", "b", "c"], ["b", "c", "d"]), 2);
});

test("transcriptAppendStart never treats a shorter live history as new", () => {
  assert.equal(transcriptAppendStart(["a", "b", "c"], ["b", "c"]), 2);
  assert.equal(transcriptAppendStart(["a", "b", "c"], []), 0);
});
