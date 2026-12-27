import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { McpService } from "@spiritagent/agent-core";
import { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import { LspService } from "@spiritagent/lsp";
import type { HarnessTool } from "@spiritagent/provider";
import {
  restoreHostFileChanges,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import { createNoopPeer } from "../src/noop-peer.js";
import { createHarnessFileChanges } from "../src/runtime-factory/harness-file-changes.js";
import { setupRuntimeToolExecutor } from "../src/runtime-factory/tool-executor-setup.js";

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "harness-changes-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const file = join(workspace, "source.txt");
  const changes: HostRecordedFileChange[] = [];
  const tracker = createHarnessFileChanges(workspace, {
    recordFileChange(change) {
      changes.push(change);
    },
  });
  return { root, workspace, file, changes, tracker };
}

function write(path: string, modified: string): HarnessTool {
  return { id: "write", name: "write", operation: { kind: "create_file", path, modified } };
}

it("syncs verified native writes to LSP and preserves rewind even if synchronization fails", async () => {
  const { root, workspace, file } = await setup();
  const mcpService = new McpService(workspace, false);
  onTestFinished(() => mcpService.dispose());
  vi.spyOn(mcpService, "ensureToolingCacheInBackground").mockImplementation(() => {});
  const toolExecutor = new HostToolExecutorProxy(createNoopPeer(), mcpService);
  vi.spyOn(toolExecutor, "setLspWorkspaceRoot").mockResolvedValue(undefined);
  const lsp = new LspService(workspace);
  onTestFinished(() => lsp.dispose());
  vi.spyOn(toolExecutor, "lspServiceSnapshot").mockReturnValue(lsp);
  const sync = vi
    .spyOn(lsp, "syncFromRecordedChange")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(undefined);
  const onFileChange = vi.fn();
  const { fileChangeObserver } = await setupRuntimeToolExecutor({
    workspaceRoot: workspace,
    spiritDataDir: root,
    sessionId: "test",
    threadId: "test",
    mcpService,
    toolExecutor,
    onFileChange,
    isDreamCollector: false,
    approvalLevel: "default",
    webFetchEnabled: false,
  });
  const tracker = createHarnessFileChanges(workspace, fileChangeObserver);
  for (const content of ["first", "second"]) {
    const tool = write(file, content);
    await tracker.allowed(tool);
    await writeFile(file, content);
    void tracker.done(tool);
  }
  await tracker.flush();
  expect(sync.mock.calls).toMatchObject([
    [{ kind: "create_file", after: { content: "first" } }],
    [{ kind: "edit_file", before: { content: "first" }, after: { content: "second" } }],
  ]);
  expect(onFileChange.mock.calls).toEqual(sync.mock.calls);
});

it("rewinds a content-only overwrite, unique hunks and a deletion from full disk snapshots", async () => {
  const { file, changes, tracker } = await setup();
  await writeFile(file, "original\r\n");
  const overwrite: HarnessTool = {
    name: "write",
    id: "write",
    operation: { kind: "edit_file", path: "source.txt", modified: "prefix a b suffix\n" },
  };
  await tracker.allowed(overwrite, "host-id");
  await writeFile(file, "prefix a b suffix\n");
  void tracker.done(overwrite);

  const edit: HarnessTool = {
    id: "edit",
    name: "replace",
    operation: {
      kind: "edit_file",
      path: file,
      edits: [
        { original: "b", modified: "B" },
        { original: "a", modified: "A" },
      ],
    },
  };
  await tracker.allowed(edit);
  await writeFile(file, "prefix A B suffix\n");
  void tracker.done(edit);

  const deletion: HarnessTool = {
    id: "delete",
    name: "delete",
    operation: { kind: "delete_file", path: file },
  };
  await tracker.allowed(deletion);
  await unlink(file);
  void tracker.done(deletion);
  await tracker.flush();
  expect(changes).toMatchObject([
    {
      kind: "edit_file",
      toolCallId: "host-id",
      resolvedPath: file,
      before: { content: "original\r\n" },
    },
    {
      kind: "edit_file",
      before: { content: "prefix a b suffix\n" },
      after: { content: "prefix A B suffix\n" },
    },
    { kind: "delete_file", after: { exists: false } },
  ]);
  expect(await restoreHostFileChanges(changes)).toEqual({ restored: 3, skipped: 0, warnings: [] });
  expect(await readFile(file, "utf8")).toBe("original\r\n");
});

it("records an empty created file once and preserves a subsequent user edit", async () => {
  const { file, changes, tracker } = await setup();
  const tool = write(file, "");
  await tracker.allowed({ ...tool, operation: { kind: "edit_file", path: file, modified: "" } });
  await writeFile(file, "");
  await tracker.done(tool);
  await tracker.done(tool);
  expect(changes).toMatchObject([
    { kind: "create_file", before: { exists: false }, after: { content: "" } },
  ]);
  await writeFile(file, "user");
  expect(await restoreHostFileChanges(changes)).toMatchObject({ skipped: 1 });
  expect(await readFile(file, "utf8")).toBe("user");
});

it("accepts a unique single replacement only when the entire file matches", async () => {
  const { file, changes, tracker } = await setup();
  const tool: HarnessTool = {
    id: "replace",
    name: "replace",
    operation: {
      kind: "edit_file",
      path: file,
      original: "old",
      modified: "new",
    },
  };
  for (const result of ["new", "user new", "prefix new"]) {
    await writeFile(file, "prefix old");
    await tracker.allowed(tool);
    await writeFile(file, result);
    await tracker.done(tool);
  }
  expect(changes).toMatchObject([
    {
      before: { content: "prefix old" },
      after: { content: "prefix new" },
    },
  ]);
});

it("does not attribute overlapping writes of identical content to either call", async () => {
  const { file, changes, tracker } = await setup();
  const first = write(file, "new");
  const second = { ...first, id: "other" };
  await tracker.allowed(first);
  await tracker.allowed(second);
  await writeFile(file, "new");
  await tracker.done(first);
  await tracker.done(second);
  expect(changes).toEqual([]);
});

it("ignores unapproved, failed, redirected and concurrently modified writes", async () => {
  const { file, changes, tracker } = await setup();
  const tool = write(file, "saved");
  await tracker.allowed(tool);
  await writeFile(file, "saved");
  await tracker.done({ ...tool, id: "unapproved" });
  tracker.failed(tool);
  await tracker.done(tool);

  await unlink(file);
  await tracker.allowed(tool);
  await writeFile(file, "saved");
  await tracker.done(write(file + ".other", "saved"));
  await tracker.done(tool);

  await unlink(file);
  await tracker.allowed(tool);
  await writeFile(file, "user edits");
  await tracker.done(tool);
  expect(changes).toEqual([]);
});

it.each([
  { original: "aa", modified: "x" },
  { original: "missing", modified: "x" },
  {
    edits: [
      { original: "aaa", modified: "a" },
      { original: "aab", modified: "b" },
    ],
  },
])(
  "does not infer a rewind from ambiguous, overlapping or stale fragments $original",
  async (edits) => {
    const { file, changes, tracker } = await setup();
    await writeFile(file, "aaab");
    const tool: HarnessTool = {
      id: "edit",
      name: "edit",
      operation: { kind: "edit_file", path: file, ...edits },
    };
    await tracker.allowed(tool);
    await writeFile(file, "xab");
    await tracker.done(tool);
    expect(changes).toEqual([]);
  },
);

it("refuses workspace escapes and rechecks the path after a directory swap", async () => {
  const { root, workspace, changes, tracker } = await setup();
  const outside = join(root, "outside");
  const subdir = join(workspace, "subdir");
  await mkdir(outside);
  await mkdir(subdir);
  const redirected = write(join(subdir, "new"), "saved");
  await tracker.allowed(redirected);
  await rename(subdir, subdir + "-old");
  await symlink(outside, subdir, "junction");
  await writeFile(join(outside, "new"), "saved");
  await tracker.done(redirected);

  for (const file of [join(outside, "direct"), join(subdir, "indirect")]) {
    const tool = write(file, "saved");
    await tracker.allowed(tool);
    await writeFile(file, "saved");
    await tracker.done(tool);
  }
  expect(changes).toEqual([]);
});

it("never treats invalid, binary or oversized preimages as missing files", async () => {
  const { file, changes, tracker } = await setup();
  const tool = write(file, "saved");
  for (const data of [Buffer.from([0xff]), "a\0b", "x".repeat(2 * 1024 * 1024 + 1)]) {
    await writeFile(file, data);
    await tracker.allowed(tool);
    await writeFile(file, "saved");
    await tracker.done(tool);
  }
  expect(changes).toEqual([]);
});
