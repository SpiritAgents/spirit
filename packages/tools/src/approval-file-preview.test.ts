import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { onTestFinished, test } from "vitest";

import {
  APPROVAL_FILE_PREVIEW_MAX_BYTES,
  buildApprovalFileContentPreview,
  buildApprovalFileDiffPreview,
} from "@spiritagent/permissions/approval-file-preview";
import { NodeHostToolService } from "./tools.js";

async function createWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "spirit-approval-preview-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspaceRoot = join(root, "workspace");
  await mkdir(workspaceRoot);
  const service = new NodeHostToolService({ workspaceRoot, spiritDataDir: join(root, "data") });
  const approvalFor = async (request: Parameters<typeof service.authorize>[0]) => {
    const decision = await service.authorize(request);
    assert.equal(decision.kind, "need-approval");
    return decision.approval;
  };
  return { root, workspaceRoot, service, approvalFor };
}

test("file approvals show new content, edit snippets and the original deleted file", async () => {
  const { workspaceRoot, approvalFor } = await createWorkspace();
  const path = "scratch.log";
  const original = "alpha\nbeta\n";
  await writeFile(join(workspaceRoot, path), original);

  const create = await approvalFor({
    name: "create_file",
    path: "docs/notes.md",
    content: "# Notes\n",
  });
  assert.equal(create.kind, "create_file");
  assert.deepEqual(create.fileDiffPreview, {
    path: "docs/notes.md",
    original: "",
    modified: "# Notes\n",
    operation: "create",
  });

  const edit = await approvalFor({ name: "edit_file", path, old_text: "beta", new_text: "BETA" });
  assert.equal(edit.kind, "edit_file");
  assert.deepEqual(edit.fileDiffPreview, {
    path,
    original: "beta",
    modified: "BETA",
    operation: "update",
  });

  const deleted = await approvalFor({ name: "delete_file", path });
  assert.equal(deleted.kind, "delete_file");
  assert.deepEqual(deleted.fileDiffPreview, { path, original, modified: "", operation: "delete" });
});

test("patch approvals show complete before and after content for each operation", async () => {
  const { workspaceRoot, approvalFor } = await createWorkspace();
  const path = "scratch.log";
  const original = "alpha\nbeta\n";
  await writeFile(join(workspaceRoot, path), original);

  const create = await approvalFor({
    name: "apply_patch",
    operation: { type: "create_file", path: "added.ts", diff: "+one\n+two\n*** End Patch" },
  });
  assert.equal(create.kind, "apply_patch");
  assert.deepEqual(create.fileDiffPreview, {
    path: "added.ts",
    original: "",
    modified: "one\ntwo",
    operation: "create",
  });

  const update = await approvalFor({
    name: "apply_patch",
    operation: { type: "update_file", path, diff: "@@ \n alpha\n-beta\n+BETA\n*** End Patch" },
  });
  assert.equal(update.kind, "apply_patch");
  assert.deepEqual(update.fileDiffPreview, {
    path,
    original,
    modified: "alpha\nBETA\n",
    operation: "update",
  });

  const deleted = await approvalFor({
    name: "apply_patch",
    operation: { type: "delete_file", path },
  });
  assert.equal(deleted.kind, "apply_patch");
  assert.deepEqual(deleted.fileDiffPreview, { path, original, modified: "", operation: "delete" });
});

test("unavailable previews leave the approval prompt and metadata intact", async () => {
  const { workspaceRoot, approvalFor } = await createWorkspace();
  const resolve = (path: string) => join(workspaceRoot, path);
  await writeFile(resolve("scratch.log"), "alpha\n");
  const empty = await buildApprovalFileDiffPreview(
    { kind: "edit_file", path: "scratch.log", oldText: "", newText: "beta" },
    resolve,
  );
  assert.equal(empty, undefined);

  const huge = await approvalFor({
    name: "create_file",
    path: "huge.txt",
    content: "x".repeat(APPROVAL_FILE_PREVIEW_MAX_BYTES + 1),
  });
  assert.equal(huge.kind, "create_file");
  assert.equal(huge.fileDiffPreview, undefined);

  await assert.rejects(
    buildApprovalFileDiffPreview({ kind: "delete_file", path: "missing.log" }, resolve),
  );
  const missing = await approvalFor({ name: "delete_file", path: "missing.log" });
  assert.equal(missing.kind, "delete_file");
  assert.equal(missing.fileDiffPreview, undefined);

  const operation = {
    type: "update_file" as const,
    path: "scratch.log",
    diff: "@@ \n-absent\n+noop\n*** End Patch",
  };
  await assert.rejects(buildApprovalFileDiffPreview({ kind: "apply_patch", operation }, resolve));
  const badPatch = await approvalFor({ name: "apply_patch", operation });
  assert.equal(badPatch.kind, "apply_patch");
  assert.equal(badPatch.fileDiffPreview, undefined);
  assert.equal(badPatch.path, "scratch.log");
  assert.equal(typeof badPatch.diffLines, "number");
});

test("external reads prompt with text and sorted directory previews, omitting binary content", async () => {
  const { root, approvalFor } = await createWorkspace();
  const outside = join(root, "outside");
  await mkdir(join(outside, "subdir"), { recursive: true });
  const file = join(outside, "notes.txt");
  const binary = join(outside, "blob.bin");
  await writeFile(file, "outside content\n");
  await writeFile(binary, Buffer.from([0x89, 0x50, 0x00, 0x4e]));

  const read = await approvalFor({ name: "read_file", path: file });
  assert.equal(read.kind, "read_path");
  assert.equal(read.workspaceExternal, true);
  assert.ok(isAbsolute(read.path));
  assert.deepEqual(read.fileContentPreview, { path: read.path, content: "outside content\n" });

  const listing = await approvalFor({ name: "ls", path: outside });
  assert.equal(listing.kind, "read_path");
  assert.deepEqual(listing.fileContentPreview, {
    path: listing.path,
    content: "subdir/\nblob.bin\nnotes.txt",
  });

  const blob = await approvalFor({ name: "read_file", path: binary });
  assert.equal(blob.kind, "read_path");
  assert.equal(blob.fileContentPreview, undefined);
  await assert.rejects(buildApprovalFileContentPreview(join(outside, "missing.txt"), "read_file"));
});

test("describeApproval supplies previews for hook prompts on auto-allowed calls", async () => {
  const { workspaceRoot, root, service } = await createWorkspace();
  await writeFile(join(workspaceRoot, "scratch.log"), "alpha\nbeta\n");

  const shell = await service.describeApproval({
    name: "shell",
    command: "pnpm test",
    reason: "Run the test suite",
  });
  assert.equal(shell?.kind, "shell");
  assert.equal(shell.command, "pnpm test");
  assert.ok(shell.terminal.length > 0);

  const create = await service.describeApproval({
    name: "create_file",
    path: "docs/notes.md",
    content: "# Notes\n",
  });
  assert.equal(create?.kind, "create_file");
  assert.equal(create.fileDiffPreview?.modified, "# Notes\n");

  const read = await service.describeApproval({ name: "read_file", path: "scratch.log" });
  assert.equal(read?.kind, "read_path");
  assert.equal(read.operation, "read_file");
  assert.equal(read.workspaceExternal, false);
  assert.equal(read.path, "scratch.log");
  assert.deepEqual(read.fileContentPreview, { path: "scratch.log", content: "alpha\nbeta\n" });

  const ls = await service.describeApproval({ name: "ls", path: root });
  assert.equal(ls?.kind, "read_path");
  assert.equal(ls.operation, "ls");
  assert.equal(ls.workspaceExternal, true);
  assert.ok(isAbsolute(ls.path));

  assert.equal(await service.describeApproval({ name: "grep", pattern: "x" }), undefined);
});

test("oversized files are rejected via stat before reading and late NUL bytes are still omitted", async () => {
  const { workspaceRoot } = await createWorkspace();
  const resolve = (p: string) => join(workspaceRoot, p);

  const oversizedPath = resolve("oversized.txt");
  await writeFile(oversizedPath, Buffer.alloc(APPROVAL_FILE_PREVIEW_MAX_BYTES + 1, 0x61));

  assert.equal(await buildApprovalFileContentPreview(oversizedPath, "read_file"), undefined);
  assert.equal(
    await buildApprovalFileDiffPreview({ kind: "delete_file", path: "oversized.txt" }, resolve),
    undefined,
  );
  assert.equal(
    await buildApprovalFileDiffPreview(
      {
        kind: "apply_patch",
        operation: {
          type: "update_file",
          path: "oversized.txt",
          diff: "@@ \n-a\n+b\n*** End Patch",
        },
      },
      resolve,
    ),
    undefined,
  );

  // NUL byte after the 8KB sniff window in a <=2MiB file is still rejected as binary.
  const lateNulPath = resolve("late-nul.bin");
  const lateNul = Buffer.alloc(16 * 1024, 0x61);
  lateNul[12_000] = 0x00;
  await writeFile(lateNulPath, lateNul);
  assert.equal(await buildApprovalFileContentPreview(lateNulPath, "read_file"), undefined);
});
