import assert from "node:assert/strict";
import { test } from "vitest";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  readComposerDraft,
  resolvePaneComposerDraft,
  writeComposerDraft,
} from "../../src/lib/composer-draft-store.ts";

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

test("readComposerDraft returns undefined for corrupted storage", () => {
  const storage = createMemoryStorage();
  storage.setItem(COMPOSER_DRAFT_STORAGE_KEY, "{not-json");

  assert.equal(readComposerDraft("any-session", storage), undefined);
});

test("pane fallback uses a consistent shared draft and sees later edits on the next restore", () => {
  const storage = createMemoryStorage();
  writeComposerDraft(
    "session",
    { localFilePaths: ["/project/file.png"], segments: [{ kind: "text", value: "Shared" }] },
    storage,
  );
  const shared = readComposerDraft("session", storage);
  const first = storage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
  writeComposerDraft(
    "pane:session",
    { localFilePaths: [], segments: [{ kind: "text", value: "Edited" }] },
    storage,
  );
  writeComposerDraft("session", { localFilePaths: [], segments: [] }, storage);
  const edited = readComposerDraft("pane:session", storage);
  const getItem = storage.getItem;
  storage.getItem = () => {
    storage.getItem = getItem;
    return first;
  };

  assert.deepEqual(resolvePaneComposerDraft(" pane:session ", " session ", storage), {
    ...shared,
    fromShared: true,
  });
  assert.deepEqual(resolvePaneComposerDraft("pane:session", "session", storage), edited);
});

test("a transient storage error during pane lookup still permits the session fallback", () => {
  const storage = createMemoryStorage();
  writeComposerDraft("session", { localFilePaths: ["/project/file.png"], segments: [] }, storage);
  const getItem = storage.getItem;
  storage.getItem = () => {
    storage.getItem = getItem;
    throw new Error("Storage unavailable");
  };

  const draft = resolvePaneComposerDraft("pane:session", "session", storage);
  assert.equal(draft?.fromShared, true);
  assert.deepEqual(draft?.localFilePaths, ["/project/file.png"]);
});
