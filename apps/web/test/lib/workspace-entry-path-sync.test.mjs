import assert from "node:assert/strict";
import { test } from "vitest";

import {
  evictRecordKeysUnderPrefix,
  joinWorkspaceAbsolutePath,
  remapWorkspaceEntryPath,
} from "../../src/lib/workspace-entry-path-sync.ts";

test("joinWorkspaceAbsolutePath joins root and relative path", () => {
  assert.equal(joinWorkspaceAbsolutePath("D:\\Projects\\app", ""), "D:\\Projects\\app");
  assert.equal(
    joinWorkspaceAbsolutePath("D:\\Projects\\app", "src/App.tsx"),
    "D:\\Projects\\app\\src\\App.tsx",
  );
  assert.equal(
    joinWorkspaceAbsolutePath("C:\\repo", "src\\components\\Button.tsx"),
    "C:\\repo\\src\\components\\Button.tsx",
  );
  assert.equal(joinWorkspaceAbsolutePath("/home/user/app", "src/lib"), "/home/user/app/src/lib");
  assert.equal(joinWorkspaceAbsolutePath("/home/user/app/", "src/lib"), "/home/user/app/src/lib");
});

test("remapWorkspaceEntryPath remaps exact and nested paths", () => {
  assert.equal(
    remapWorkspaceEntryPath("src/App.tsx", "src/Main.tsx", "src/App.tsx"),
    "src/Main.tsx",
  );
  assert.equal(
    remapWorkspaceEntryPath("src", "lib", "src/components/Button.tsx"),
    "lib/components/Button.tsx",
  );
  assert.equal(remapWorkspaceEntryPath("src", "lib", "other/App.tsx"), null);
});

test("evictRecordKeysUnderPrefix removes prefix and descendants", () => {
  const record = {
    "": { status: "ready" },
    src: { status: "ready" },
    "src/components": { status: "ready" },
    lib: { status: "ready" },
  };

  const next = evictRecordKeysUnderPrefix(record, "src");
  assert.deepEqual(next, {
    "": { status: "ready" },
    lib: { status: "ready" },
  });
});
