import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import type { NestedAgentsTrackerPort } from "@spiritagent/agent-core";

import {
  type CreateNestedAgentsTrackerOptions,
  createNestedAgentsTracker,
  extractDirectoriesFromShellCommand,
  extractStaticPrefixFromGlob,
} from "./nested-agents.js";
import { stablePathId } from "./storage.js";

type TrackerOptions = Omit<CreateNestedAgentsTrackerOptions, "workspaceRoot" | "spiritDataDir">;
type TrackerFactory = (options?: TrackerOptions) => NestedAgentsTrackerPort;

async function withTempFixture(
  run: (root: string, workspaceRoot: string, createTracker: TrackerFactory) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.resolve(tmpdir(), "spirit-nested-agents-"));
  try {
    const workspaceRoot = path.join(root, "projects", "repo");
    await mkdir(workspaceRoot, { recursive: true });
    // Keep parent rules within the fixture visible even when TMPDIR is inside another repository.
    const prefix = `${await stablePathId(root)}/`;
    const createTracker: TrackerFactory = (options = {}) =>
      createNestedAgentsTracker({
        workspaceRoot,
        ...options,
        isPathDenied: (canonical) =>
          !canonical.startsWith(prefix) || options.isPathDenied?.(canonical) === true,
      });
    await run(root, workspaceRoot, createTracker);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function discover(
  tracker: NestedAgentsTrackerPort,
  request: { name: string; [key: string]: unknown },
  rawOutput = "",
) {
  return tracker.discoverForToolCall({ toolName: request.name, request, rawOutput, failed: false });
}

test("extractStaticPrefixFromGlob returns leading non-glob directory segments", () => {
  assert.equal(extractStaticPrefixFromGlob("packages/icons/**/*.ts"), "packages/icons");
  assert.equal(extractStaticPrefixFromGlob("./apps/site/content/*.mdx"), "apps/site/content");
  assert.equal(extractStaticPrefixFromGlob("**/*.ts"), undefined);
  assert.equal(extractStaticPrefixFromGlob("!node_modules/**"), undefined);
});

test("tracks ancestor changes across workspace boundaries and compaction", async () => {
  await withTempFixture(async (root, workspaceRoot, createTracker) => {
    const outerAgents = path.join(root, "projects", "AGENTS.md");
    const rootAgents = path.join(workspaceRoot, "AGENTS.md");
    const pkgAgents = path.join(workspaceRoot, "packages", "icons", "AGENTS.md");
    const leafFile = path.join(workspaceRoot, "packages", "icons", "src", "star.svg");

    await mkdir(path.dirname(leafFile), { recursive: true });
    await writeFile(outerAgents, "# Outer Projects Rules\n");
    await writeFile(rootAgents, "# Repo Root Rules\n");
    await writeFile(pkgAgents, "# Icons Rules v1\n");
    await writeFile(leafFile, "<svg/>");

    const systemRules = [{ path: rootAgents, content: "# Repo Root Rules\n" }];
    const tracker = createTracker({
      getSystemInjectedAgentsRules: () => systemRules,
    });

    const read = () =>
      discover(tracker, { name: "read_file", path: "packages/icons/src/star.svg" });
    const expected = [
      { path: pkgAgents, reason: "new" },
      { path: outerAgents, reason: "new" },
    ];
    assert.deepEqual(await read(), expected);
    assert.deepEqual(await read(), []);

    await writeFile(pkgAgents, "# Icons Rules v2\n");
    assert.deepEqual(await read(), [{ path: pkgAgents, reason: "updated" }]);
    assert.deepEqual(await read(), []);

    tracker.resetForCompaction();
    assert.deepEqual(await read(), expected);

    await writeFile(rootAgents, "# Repo Root Rules v2\n");
    assert.deepEqual(await read(), [{ path: rootAgents, reason: "updated" }]);
  });
});

test("ls discovers target directory, ancestors, and direct first-level child subdirectories only", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const packagesDir = path.join(workspaceRoot, "packages");
    const pkgAgents = path.join(packagesDir, "AGENTS.md");
    const childAgents = path.join(packagesDir, "alpha", "AGENTS.md");
    const grandchildAgents = path.join(packagesDir, "alpha", "deep", "AGENTS.md");
    const nodeModulesAgents = path.join(packagesDir, "node_modules", "AGENTS.md");

    await mkdir(path.dirname(grandchildAgents), { recursive: true });
    await mkdir(path.dirname(nodeModulesAgents), { recursive: true });
    await writeFile(pkgAgents, "# Packages\n");
    await writeFile(childAgents, "# Alpha\n");
    await writeFile(grandchildAgents, "# Deep\n");
    await writeFile(nodeModulesAgents, "# Ignored\n");

    const tracker = createTracker();
    const notifications = await discover(tracker, { name: "ls", path: packagesDir });
    assert.deepEqual(notifications, [
      { path: childAgents, reason: "new" },
      { path: pkgAgents, reason: "new" },
    ]);
  });
});

test("nested rule discovery applies current read_file denials even on file cache hits", async () => {
  await withTempFixture(async (root, repo) => {
    const workspaceRoot = path.resolve(await stablePathId(repo));
    const dir = path.join(workspaceRoot, "docs");
    const file = path.join(dir, "AGENTS.md");
    await mkdir(dir);
    await writeFile(file, "# Docs\n");
    const timestamp = 1_700_000_000;
    await utimes(file, timestamp, timestamp);

    // The real permission loader also covers rules above the temporary workspace.
    const ancestors: Record<string, string> = {};
    for (let parent = path.dirname(workspaceRoot); ; parent = path.dirname(parent)) {
      ancestors[await stablePathId(path.join(parent, "AGENTS.md"))] = "deny";
      if (parent === path.dirname(parent)) break;
    }
    const config = path.join(root, "config.json");
    let mtime = timestamp;
    const writeRules = async (rules: Record<string, string>) => {
      const permission = { read_file: { ...ancestors, ...rules } };
      await writeFile(config, JSON.stringify({ schemaVersion: 1, providers: [], permission }));
      mtime += 10;
      await utimes(config, mtime, mtime);
    };
    const tracker = createNestedAgentsTracker({ workspaceRoot, spiritDataDir: root });
    const check = async () => {
      tracker.resetForCompaction();
      return discover(tracker, { name: "ls", path: workspaceRoot });
    };

    await writeRules({ "docs/*": "ask" });
    assert.deepEqual(await check(), [{ path: file, reason: "new" }]);
    await writeRules({ "docs/*": "deny", "docs/AGENTS.md": "allow" });
    assert.deepEqual(await check(), []);
    await writeRules({ [file]: "deny", "*": "ask" });
    assert.deepEqual(await check(), []);
    await writeRules({});
    assert.deepEqual(await check(), [{ path: file, reason: "new" }]);
  });
});

test("glob and grep discover from both static prefixes and matched file paths", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const shared = path.join(workspaceRoot, "packages", "AGENTS.md");
    const prefix = path.join(workspaceRoot, "packages", "a", "AGENTS.md");
    const globMatch = path.join(workspaceRoot, "packages", "b", "AGENTS.md");
    const hyphen = path.join(workspaceRoot, "packages", "lib-2-utils", "AGENTS.md");
    const sibling = path.join(workspaceRoot, "packages", "pkg-z", "AGENTS.md");
    for (const rule of [shared, prefix, globMatch, hyphen, sibling]) {
      await mkdir(path.dirname(rule), { recursive: true });
      await writeFile(rule, "# Rules\n");
    }
    const matches = ["packages/lib-2-utils/issue-123-fix.ts", "packages/pkg-z/index.ts"];
    for (const file of matches) {
      await writeFile(path.join(workspaceRoot, file), "export {};\n");
    }
    const tracker = createTracker();
    const grep = await discover(
      tracker,
      { name: "grep", pattern: "export", glob: "./packages/a/**/*.ts" },
      JSON.stringify({
        mode: "content",
        matches: matches.map((file) => ({ file, line: 1, text: "export {};" })),
      }),
    );
    assert.deepEqual(grep, [
      { path: prefix, reason: "new" },
      { path: hyphen, reason: "new" },
      { path: sibling, reason: "new" },
      { path: shared, reason: "new" },
    ]);

    await writeFile(path.join(workspaceRoot, "packages/b/index.ts"), "export {};");
    const glob = await discover(
      tracker,
      { name: "glob", pattern: "**/*.ts" },
      JSON.stringify({ matches: ["packages/b/index.ts"] }),
    );
    assert.deepEqual(glob, [{ path: globMatch, reason: "new" }]);
  });
});

test("direct read_file and edit_file on AGENTS.md skip self-reminder while discovering parents", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const parentAgents = path.join(workspaceRoot, "packages", "AGENTS.md");
    const childAgents = path.join(workspaceRoot, "packages", "icons", "AGENTS.md");
    const siblingFile = path.join(workspaceRoot, "packages", "icons", "src", "a.ts");

    await mkdir(path.dirname(siblingFile), { recursive: true });
    await writeFile(parentAgents, "# Packages\n");
    await writeFile(childAgents, "# Icons v1\n");
    await writeFile(siblingFile, "export {};\n");

    const tracker = createTracker();
    const agents = "packages/icons/AGENTS.md";
    const readSibling = () =>
      discover(tracker, { name: "read_file", path: "packages/icons/src/a.ts" });
    assert.deepEqual(await discover(tracker, { name: "read_file", path: agents }), [
      { path: parentAgents, reason: "new" },
    ]);
    assert.deepEqual(await readSibling(), []);
    await writeFile(childAgents, "# Icons v2\n");
    assert.deepEqual(await discover(tracker, { name: "edit_file", path: agents }), []);
    assert.deepEqual(await readSibling(), []);
  });
});

test("file operations, diagnostics and attachments resolve rules from the affected paths", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const tracker = createTracker();
    for (const [dir, request] of [
      ["a", { name: "create_file", path: "a/new.ts" }],
      ["b", { name: "apply_patch", operation: { type: "update_file", path: "b/index.ts" } }],
      ["c", { name: "get_diagnostics", paths: ["c/index.ts"] }],
      ["d", undefined],
    ] as const) {
      const rule = path.join(workspaceRoot, dir, "AGENTS.md");
      await mkdir(path.dirname(rule));
      await writeFile(rule, "# Rules\n");
      const file = path.join(workspaceRoot, dir, "index.ts");
      await writeFile(file, "");
      const found = request
        ? await discover(tracker, request)
        : await tracker.discoverForWorkspaceFiles([file]);
      assert.deepEqual(found, [{ path: rule, reason: "new" }]);
    }
  });
});

test("shell command extractor tracks cd, flags, external paths, and avoids false positives", async () => {
  await withTempFixture(async (root, workspaceRoot, createTracker) => {
    const externalDir = path.join(root, "external");
    const externalAgents = path.join(externalDir, "AGENTS.md");
    const pkgDir = path.join(workspaceRoot, "packages", "cli");
    const pkgSubDir = path.join(pkgDir, "src");
    const pkgAgents = path.join(pkgDir, "AGENTS.md");
    const subAgents = path.join(pkgSubDir, "AGENTS.md");

    await mkdir(externalDir, { recursive: true });
    await mkdir(pkgSubDir, { recursive: true });
    await writeFile(externalAgents, "# External\n");
    await writeFile(pkgAgents, "# CLI\n");
    await writeFile(subAgents, "# CLI Src\n");
    await writeFile(path.join(pkgSubDir, "main.ts"), "export {};\n");
    await writeFile(path.join(externalDir, "note.txt"), "hello\n");

    const dirs = (command: string) => extractDirectoriesFromShellCommand(command, workspaceRoot);
    assert.deepEqual(await dirs("echo application/json && git status origin/main"), []);

    const fakeToolchainBin = path.join(root, "toolchain", "v1", "bin", "runner");
    const projectScript = path.join(pkgDir, "scripts", "check.sh");
    await mkdir(path.dirname(fakeToolchainBin), { recursive: true });
    await mkdir(path.dirname(projectScript), { recursive: true });
    await writeFile(fakeToolchainBin, "#!/bin/sh\n");
    await writeFile(projectScript, "#!/bin/sh\n");

    assert.deepEqual(await dirs(`${JSON.stringify(fakeToolchainBin)} -e "console.log(1)"`), []);

    assert.deepEqual(await dirs("./packages/cli/scripts/check.sh"), [path.dirname(projectScript)]);

    assert.deepEqual(await dirs("echo ok >packages/cli/src/out.txt 2>&1"), [pkgSubDir]);

    // The shell opens redirections before it changes directory.
    const rootLogsDir = path.join(workspaceRoot, "logs");
    const pkgLogsDir = path.join(pkgDir, "logs");
    await mkdir(rootLogsDir, { recursive: true });
    await mkdir(pkgLogsDir, { recursive: true });
    assert.deepEqual(await dirs("cd packages/cli > logs/out.txt"), [pkgDir, rootLogsDir]);

    const notePath = JSON.stringify(path.join(externalDir, "note.txt"));
    const rootSrcDir = path.join(workspaceRoot, "src");
    await mkdir(rootSrcDir, { recursive: true });
    await writeFile(path.join(rootSrcDir, "main.ts"), "export {};\n");
    assert.deepEqual(await dirs(`cd "$TARGET_DIR" && cat src/main.ts && cat ${notePath}`), [
      externalDir,
    ]);

    assert.deepEqual(await dirs(`cd packages/cli && cd - && cat src/main.ts && cat ${notePath}`), [
      pkgDir,
      externalDir,
    ]);

    assert.deepEqual(await dirs('cat "packages/cli/src/main.ts'), []);

    const tracker = createTracker();
    const notifications = await discover(tracker, {
      name: "shell",
      command: `cd packages/cli && cat src/main.ts && cat --file=${notePath}`,
    });

    assert.deepEqual(notifications, [
      { path: subAgents, reason: "new" },
      { path: pkgAgents, reason: "new" },
      { path: externalAgents, reason: "new" },
    ]);
  });
});

test("respects disabled root AGENTS.md, permission deny rules, symlinks, and state snapshot/restore", async () => {
  await withTempFixture(async (root, workspaceRoot, createTracker) => {
    const rootAgents = path.join(workspaceRoot, "AGENTS.md");
    const secretDir = path.join(root, "secret");
    const secretAgents = path.join(secretDir, "AGENTS.md");
    const targetDoc = path.join(workspaceRoot, "docs", "REAL.md");
    const linkedAgents = path.join(workspaceRoot, "docs", "AGENTS.md");

    await mkdir(secretDir, { recursive: true });
    await mkdir(path.dirname(targetDoc), { recursive: true });
    await writeFile(rootAgents, "# Disabled Root\n");
    await writeFile(secretAgents, "# Secret\n");
    await writeFile(targetDoc, "# Symlinked Docs Rules\n");
    await symlink(targetDoc, linkedAgents);
    await writeFile(path.join(workspaceRoot, "docs", "page.md"), "hi\n");
    await writeFile(path.join(secretDir, "data.txt"), "x\n");

    const deniedRule = await stablePathId(secretAgents);
    const options = {
      getDisabledAgentsPaths: () => [rootAgents],
      isPathDenied: (canonical: string) => canonical === deniedRule,
    };
    const tracker = createTracker(options);
    const docs = { name: "read_file", path: "docs/page.md" };
    assert.deepEqual(await discover(tracker, docs), [{ path: linkedAgents, reason: "new" }]);
    assert.deepEqual(
      await discover(tracker, { name: "read_file", path: path.join(secretDir, "data.txt") }),
      [],
    );

    const restored = createTracker(options);
    restored.restoreState(tracker.snapshotState());
    assert.deepEqual(await discover(restored, docs), []);
  });
});

test("execute script text alone does not count as file access", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const pkgAgents = path.join(workspaceRoot, "packages", "alpha", "AGENTS.md");
    const pkgFile = path.join(workspaceRoot, "packages", "alpha", "src", "index.ts");
    await mkdir(path.dirname(pkgFile), { recursive: true });
    await writeFile(pkgAgents, "# Alpha\n");
    await writeFile(pkgFile, "export const x = 1;\n");

    const executeNotifs = await discover(createTracker(), {
      name: "execute",
      code: 'return await tools.read_file({ path: "packages/alpha/src/index.ts" });',
    });
    assert.deepEqual(executeNotifs, []);
  });
});

test("AGENTS.md cache invalidates on mtime/content changes and deletion, and ls follows symlinked dirs", async () => {
  await withTempFixture(async (_root, workspaceRoot, createTracker) => {
    const pkgDir = path.join(workspaceRoot, "packages", "cached");
    const pkgAgents = path.join(pkgDir, "AGENTS.md");
    const srcFile = path.join(pkgDir, "index.ts");
    const targetDir = path.join(workspaceRoot, "external-target");
    const targetAgents = path.join(targetDir, "AGENTS.md");
    const lsRoot = path.join(workspaceRoot, "ls-root");

    await mkdir(pkgDir, { recursive: true });
    await mkdir(targetDir, { recursive: true });
    await mkdir(lsRoot, { recursive: true });
    await writeFile(pkgAgents, "# Rules v1\n");
    await writeFile(srcFile, "export const v = 1;\n");
    await writeFile(targetAgents, "# Symlinked Dir Rules\n");
    await symlink(targetDir, path.join(lsRoot, "linked-sub"));

    // Backdate mtime so the cache entry is non-racy and actually exercises the stat cache hit path.
    const past = new Date(Date.now() - 10_000);
    await utimes(pkgAgents, past, past);

    const tracker = createTracker();
    const readPkg = () =>
      discover(tracker, { name: "read_file", path: "packages/cached/index.ts" });

    assert.deepEqual(await readPkg(), [{ path: pkgAgents, reason: "new" }]);
    // Warm cache hit: no notification.
    assert.deepEqual(await readPkg(), []);

    // Same-byte-length edit with newer mtime must invalidate cache and emit "updated".
    await writeFile(pkgAgents, "# Rules v2\n");
    const newer = new Date(Date.now() - 5_000);
    await utimes(pkgAgents, newer, newer);
    assert.deepEqual(await readPkg(), [{ path: pkgAgents, reason: "updated" }]);
    assert.deepEqual(await readPkg(), []);

    // Deletion must evict the cache entry cleanly.
    await unlink(pkgAgents);
    assert.deepEqual(await readPkg(), []);

    // Re-creating with new content after deletion must emit "updated".
    await writeFile(pkgAgents, "# Rules v3\n");
    assert.deepEqual(await readPkg(), [{ path: pkgAgents, reason: "updated" }]);

    // ls must still follow symlinked child directories when scanning for AGENTS.md.
    const lsNotifs = await discover(tracker, { name: "ls", path: lsRoot });
    assert.deepEqual(lsNotifs, [
      { path: path.join(lsRoot, "linked-sub", "AGENTS.md"), reason: "new" },
    ]);
  });
});

test("re-resolves disabled AGENTS.md created later under a symlinked path and denies retargeted parent symlinks", async () => {
  await withTempFixture(async (root, workspaceRoot, createTracker) => {
    const realWorkspaceLink = path.join(root, "ws-link");
    await symlink(workspaceRoot, realWorkspaceLink);

    const lateDisabledViaLink = path.join(realWorkspaceLink, "late", "AGENTS.md");
    const lateDir = path.join(workspaceRoot, "late");
    const lateFile = path.join(lateDir, "index.ts");
    await mkdir(lateDir, { recursive: true });
    await writeFile(lateFile, "export {};\n");

    const allowedTarget = path.join(root, "allowed-parent");
    const deniedTarget = path.join(root, "denied-parent");
    await mkdir(allowedTarget, { recursive: true });
    const ruleInAllowed = path.join(allowedTarget, "AGENTS.md");
    await writeFile(ruleInAllowed, "# Same Inode Rules\n");
    const past = new Date(Date.now() - 10_000);
    await utimes(ruleInAllowed, past, past);

    const parentLink = path.join(workspaceRoot, "linked-parent");
    await symlink(allowedTarget, parentLink);
    await writeFile(path.join(allowedTarget, "a.ts"), "export {};\n");

    const deniedPrefix = `${await stablePathId(root)}/denied-parent/`;
    const tracker = createTracker({
      getDisabledAgentsPaths: () => [lateDisabledViaLink],
      isPathDenied: (canonical) => canonical.startsWith(deniedPrefix),
    });

    // First discovery runs while late/AGENTS.md does not yet exist; linked-parent is allowed and cached.
    assert.deepEqual(await discover(tracker, { name: "read_file", path: "late/index.ts" }), []);
    assert.deepEqual(await discover(tracker, { name: "read_file", path: "linked-parent/a.ts" }), [
      { path: path.join(parentLink, "AGENTS.md"), reason: "new" },
    ]);

    // Creating late/AGENTS.md afterwards must still be suppressed by disabledKeys.
    await writeFile(path.join(lateDir, "AGENTS.md"), "# Should Stay Disabled\n");
    assert.deepEqual(await discover(tracker, { name: "read_file", path: "late/index.ts" }), []);

    // Move allowed-parent -> denied-parent (preserving AGENTS.md inode/size/mtime) and retarget symlink.
    await rename(allowedTarget, deniedTarget);
    await unlink(parentLink);
    await symlink(deniedTarget, parentLink);
    tracker.resetForCompaction();

    assert.deepEqual(
      await discover(tracker, { name: "read_file", path: "linked-parent/a.ts" }),
      [],
    );
  });
});
