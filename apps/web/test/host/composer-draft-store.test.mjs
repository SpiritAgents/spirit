import assert from "node:assert/strict";
import { test } from "vitest";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  readComposerDraft,
  writeComposerDraft,
} from "../../../../packages/sessions/dist/lib/composer-draft-store.js";

function createMemoryStorage() {
  const values = new Map();
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    values,
  };
}

test("writeComposerDraft and readComposerDraft round-trip text attachments and segments", () => {
  const storage = createMemoryStorage();
  const draftKey = "11111111-1111-4111-8111-111111111111";
  const segments = [
    { kind: "text", value: "fix " },
    { kind: "workspaceFile", path: "src/App.tsx" },
    { kind: "skill", alias: "/git-commit" },
  ];

  writeComposerDraft(
    draftKey,
    {
      localFilePaths: ["D:\\tmp\\note.png", "D:/tmp/note.png"],
      segments,
    },
    storage,
  );

  const restored = readComposerDraft(draftKey, storage);
  assert.deepEqual(restored, {
    text: "fix @src/App.tsx",
    localFilePaths: ["D:/tmp/note.png"],
    segments,
    updatedAt: restored.updatedAt,
  });
  assert.equal(typeof restored.updatedAt, "number");
});

test("writeComposerDraft deletes empty drafts", () => {
  const storage = createMemoryStorage();
  const draftKey = "session-empty";

  writeComposerDraft(
    draftKey,
    { localFilePaths: [], segments: [{ kind: "text", value: "temp" }] },
    storage,
  );
  writeComposerDraft(
    draftKey,
    { localFilePaths: [], segments: [{ kind: "text", value: "   " }] },
    storage,
  );

  assert.equal(readComposerDraft(draftKey, storage), undefined);
  const raw = JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY));
  assert.equal(raw.drafts["session-empty"], undefined);
});

test("readComposerDraft discards v1 drafts without migration", () => {
  const storage = createMemoryStorage();
  storage.setItem(
    COMPOSER_DRAFT_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      drafts: {
        "legacy-session": {
          text: "@README.md hello",
          localFilePaths: [],
          updatedAt: 1,
        },
      },
    }),
  );

  assert.equal(readComposerDraft("legacy-session", storage), undefined);
});

test("readComposerDraft returns undefined for corrupted storage", () => {
  const storage = createMemoryStorage();
  storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, "{not-json");

  assert.equal(readComposerDraft("any-session", storage), undefined);
});
