import assert from "node:assert/strict";
import { test } from "vitest";

import {
  LOCAL_FILE_PREVIEW_CACHE_MAX_ENTRIES,
  readCachedLocalFilePreviewDataUrl,
  rememberLocalFilePreviewDataUrl,
} from "@spiritagent/ui/composer";

test("preview data url cache evicts least recently used entry beyond the cap", () => {
  const cap = LOCAL_FILE_PREVIEW_CACHE_MAX_ENTRIES;
  for (let index = 0; index < cap; index += 1) {
    rememberLocalFilePreviewDataUrl(`/tmp/lru-${index}.png`, `data:image/png;base64,${index}`);
  }
  assert.equal(readCachedLocalFilePreviewDataUrl("/tmp/lru-0.png"), "data:image/png;base64,0");

  // After reading lru-0 it becomes most recently used; inserting one more should evict lru-1, not lru-0
  rememberLocalFilePreviewDataUrl("/tmp/lru-extra.png", "data:image/png;base64,extra");
  assert.equal(readCachedLocalFilePreviewDataUrl("/tmp/lru-0.png"), "data:image/png;base64,0");
  assert.equal(readCachedLocalFilePreviewDataUrl("/tmp/lru-1.png"), undefined);
  assert.equal(
    readCachedLocalFilePreviewDataUrl("/tmp/lru-extra.png"),
    "data:image/png;base64,extra",
  );
});

test("remembering an existing path refreshes recency instead of duplicating", () => {
  const cap = LOCAL_FILE_PREVIEW_CACHE_MAX_ENTRIES;
  for (let index = 0; index < cap; index += 1) {
    rememberLocalFilePreviewDataUrl(`/tmp/refresh-${index}.png`, `data:image/png;base64,${index}`);
  }
  rememberLocalFilePreviewDataUrl("/tmp/refresh-0.png", "data:image/png;base64,updated");
  rememberLocalFilePreviewDataUrl("/tmp/refresh-extra.png", "data:image/png;base64,extra");

  assert.equal(
    readCachedLocalFilePreviewDataUrl("/tmp/refresh-0.png"),
    "data:image/png;base64,updated",
  );
  assert.equal(readCachedLocalFilePreviewDataUrl("/tmp/refresh-1.png"), undefined);
});
