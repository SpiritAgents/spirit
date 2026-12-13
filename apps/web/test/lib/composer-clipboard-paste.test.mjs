import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveComposerClipboardPasteAction } from "../../src/lib/composer-clipboard-paste.ts";

test("attaches non-image and multi-file OS clipboard paths instead of falling through to text", () => {
  const action = resolveComposerClipboardPasteAction(
    {
      files: [],
      items: [{ kind: "string", type: "text/plain" }],
    },
    {
      getPathForFile: () => null,
      readClipboardFilePaths: () => ["/Users/alice/notes.md", "/Users/alice/report.pdf"],
    },
  );

  assert.deepEqual(action, {
    kind: "files",
    paths: ["/Users/alice/notes.md", "/Users/alice/report.pdf"],
  });
});

test("preserves original disk paths for copied image files instead of re-encoding PNG copies", () => {
  const imageFile = { name: "photo.png", type: "image/png" };
  const action = resolveComposerClipboardPasteAction(
    {
      files: [imageFile],
      items: [{ kind: "file", type: "image/png" }],
    },
    {
      getPathForFile: (file) => (file === imageFile ? "/Users/alice/photo.png" : null),
      readClipboardFilePaths: () => ["/Users/alice/photo.png"],
    },
  );

  assert.deepEqual(action, {
    kind: "files",
    paths: ["/Users/alice/photo.png"],
  });
});

test("falls back to raw clipboard image ingestion for screenshots without disk paths", () => {
  const screenshotBlob = { name: "image.png", type: "image/png" };
  const action = resolveComposerClipboardPasteAction(
    {
      files: [screenshotBlob],
      items: [{ kind: "file", type: "image/png" }],
    },
    {
      getPathForFile: () => "",
      readClipboardFilePaths: () => [],
    },
  );

  assert.deepEqual(action, { kind: "image" });
});

test("returns none for plain text clipboards so Lexical inserts text normally", () => {
  const action = resolveComposerClipboardPasteAction(
    {
      files: [],
      items: [{ kind: "string", type: "text/plain" }],
    },
    {
      getPathForFile: () => null,
      readClipboardFilePaths: () => [],
    },
  );

  assert.deepEqual(action, { kind: "none" });
});
