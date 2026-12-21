import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  createWorkspaceEntry,
  moveWorkspaceEntry,
  renameWorkspaceEntry,
  trashWorkspaceEntry,
} from "./workspace-file-operations.js";

test("createWorkspaceEntry rejects duplicate names and invalid names", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-create-reject-"));
  await writeFile(path.join(workspaceRoot, "exists.txt"), "x", "utf8");

  try {
    await assert.rejects(
      () => createWorkspaceEntry(workspaceRoot, "", "exists.txt", "file"),
      /already exists|已存在同名/u,
    );
    for (const invalid of ["", "..", "bad/name"]) {
      await assert.rejects(
        () => createWorkspaceEntry(workspaceRoot, "", invalid, "file"),
        /Invalid file name|无效文件名/u,
      );
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("moveWorkspaceEntry rejects moving a directory into itself", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-move-self-"));
  await mkdir(path.join(workspaceRoot, "src", "components"), { recursive: true });

  try {
    await assert.rejects(
      () => moveWorkspaceEntry(workspaceRoot, "src", "src/components"),
      /Cannot move a folder into itself|无法将文件夹移动到自身/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("renameWorkspaceEntry supports case-only renames", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-rename-case-"));
  await writeFile(path.join(workspaceRoot, "readme.md"), "hello", "utf8");

  try {
    const result = await renameWorkspaceEntry(workspaceRoot, "readme.md", "README.md");
    assert.equal(result.relativePath, "README.md");
    const entries = await readdir(workspaceRoot);
    assert.deepEqual(entries, ["README.md"]);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("renaming a file cannot overwrite a different file", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-rename-conflict-"));
  await writeFile(path.join(workspaceRoot, "a.txt"), "a", "utf8");
  await writeFile(path.join(workspaceRoot, "b.txt"), "b", "utf8");

  try {
    await assert.rejects(
      () => renameWorkspaceEntry(workspaceRoot, "a.txt", "b.txt"),
      /already exists|已存在同名/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("trashWorkspaceEntry rejects empty relative path before shell", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-trash-invalid-"));

  try {
    await assert.rejects(() => trashWorkspaceEntry(workspaceRoot, ""), /Invalid path|无效路径/u);
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("create, rename, and move reject symlink targets and symlinked ancestors", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "spirit-ws-symlink-ops-"));
  await mkdir(path.join(workspaceRoot, "dir"), { recursive: true });
  await writeFile(path.join(workspaceRoot, "real.txt"), "ok", "utf8");
  await symlink(
    path.join(workspaceRoot, "missing-target"),
    path.join(workspaceRoot, "broken-link"),
  );
  await symlink(path.join(workspaceRoot, "dir"), path.join(workspaceRoot, "dir-link"));

  try {
    await assert.rejects(
      () => createWorkspaceEntry(workspaceRoot, "", "broken-link", "file"),
      /symbolic link|符号链接/u,
    );
    await assert.rejects(
      () => createWorkspaceEntry(workspaceRoot, "dir-link", "child.txt", "file"),
      /symbolic link|符号链接/u,
    );
    await assert.rejects(
      () => renameWorkspaceEntry(workspaceRoot, "real.txt", "broken-link"),
      /symbolic link|符号链接/u,
    );
    await assert.rejects(
      () => moveWorkspaceEntry(workspaceRoot, "real.txt", "dir-link"),
      /symbolic link|符号链接/u,
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
