import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { configFilePath, emptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import { createSessionId } from "@spiritagent/sessions";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import {
  deriveWorkspaceCatalogLabel,
  normalizeWorkspaceCatalogKey,
  WorkspaceCatalogService,
} from "../src/workspace-catalog.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("WorkspaceCatalogService", () => {
  it("unions recentWorkspaces and stored session grouping roots, excludes home and missing dirs, and deduplicates", async () => {
    const root = await makeTempDir("spirit-ws-catalog-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const wsA = path.join(root, "alpha");
    const wsB = path.join(root, "beta");
    const wsWorktree = path.join(root, "beta.worktrees", "beta-feat-1");
    const wsSubagentOnly = path.join(root, "subagent-only");
    const wsDeleted = path.join(root, "gone");

    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
      mkdir(wsWorktree, { recursive: true }),
      mkdir(wsSubagentOnly, { recursive: true }),
    ]);

    await writeFile(
      configFilePath(dataDir),
      JSON.stringify({
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: emptyModelRef(),
        recentWorkspaces: [fakeHome, wsA, wsDeleted, `${wsA}/`],
      }),
      "utf8",
    );

    const store = openSessionStore(dataDir);
    const idB = createSessionId();
    const idHome = createSessionId();
    const idSub = createSessionId();
    store.createSession({
      id: idB,
      kind: "default",
      workspaceRoot: wsWorktree,
    });
    store.updateSession(idB, { initialized: true });
    store.createSession({
      id: idHome,
      kind: "default",
      workspaceRoot: fakeHome,
    });
    store.updateSession(idHome, { initialized: true });
    store.createSession({
      id: idSub,
      kind: "subagent",
      workspaceRoot: wsSubagentOnly,
    });
    store.updateSession(idSub, { initialized: true });

    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
    });

    const entries = await catalog.list();
    assert.deepEqual(entries, [
      { path: path.resolve(wsA), label: "alpha" },
      { path: path.resolve(wsB), label: "beta" },
    ]);
  });

  it("remembers and forgets workspaces atomically and notifies subscribers only on effective changes", async () => {
    const root = await makeTempDir("spirit-ws-catalog-mut-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const wsOne = path.join(root, "one");
    const wsTwo = path.join(root, "two");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(wsOne, { recursive: true }),
      mkdir(wsTwo, { recursive: true }),
    ]);

    const store = openSessionStore(dataDir);
    const broadcasted: string[][] = [];
    const subscribed: string[][] = [];

    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
      onChanged: (workspaces) => broadcasted.push(workspaces.map((w) => w.label)),
    });
    const unsubscribe = catalog.onChange((workspaces) =>
      subscribed.push(workspaces.map((w) => w.label)),
    );

    assert.deepEqual(await catalog.list(), []);

    const afterOne = await catalog.remember(wsOne);
    assert.deepEqual(
      afterOne.map((w) => w.label),
      ["one"],
    );
    assert.deepEqual(broadcasted, [["one"]]);
    assert.deepEqual(subscribed, [["one"]]);

    // Remembering the same workspace again is a no-op notification-wise.
    await catalog.remember(wsOne);
    assert.deepEqual(broadcasted, [["one"]]);

    // Remembering home directory is ignored.
    await catalog.remember(fakeHome);
    assert.deepEqual(broadcasted, [["one"]]);

    await catalog.remember(wsTwo);
    assert.deepEqual(broadcasted, [["one"], ["two", "one"]]);

    unsubscribe();
    await catalog.forget(wsTwo);
    assert.deepEqual(broadcasted, [["one"], ["two", "one"], ["one"]]);
    assert.deepEqual(subscribed, [["one"], ["two", "one"]]);
  });

  it("refuses to overwrite corrupt or non-object config.json on remember/forget while list() still degrades gracefully", async () => {
    const root = await makeTempDir("spirit-ws-catalog-corrupt-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const wsOne = path.join(root, "one");
    const wsSession = path.join(root, "from-session");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(wsOne, { recursive: true }),
      mkdir(wsSession, { recursive: true }),
    ]);

    const store = openSessionStore(dataDir);
    const id = createSessionId();
    store.createSession({ id, kind: "default", workspaceRoot: wsSession });
    store.updateSession(id, { initialized: true });

    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
    });

    const cfgPath = configFilePath(dataDir);
    for (const badContent of ["{not-valid-json", "[]", '"string-config"', "null"]) {
      await writeFile(cfgPath, badContent, "utf8");

      // Read-only list() still degrades gracefully and returns session-backed workspaces.
      const listed = await catalog.list();
      assert.deepEqual(listed, [{ path: path.resolve(wsSession), label: "from-session" }]);

      // Mutating remember() and forget() must throw and leave config.json untouched.
      await assert.rejects(() => catalog.remember(wsOne));
      assert.equal(await readFile(cfgPath, "utf8"), badContent);

      await assert.rejects(() => catalog.forget(wsOne));
      assert.equal(await readFile(cfgPath, "utf8"), badContent);
    }
  });

  it("keeps monorepo subdirectories distinct from outer git roots while still collapsing linked git worktrees", async () => {
    const root = await makeTempDir("spirit-ws-catalog-git-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const monoRoot = path.join(root, "monorepo");
    const subApp = path.join(monoRoot, "packages", "app");
    const linkedWt = path.join(root, "linked-wt");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(subApp, { recursive: true }),
    ]);

    execFileSync("git", ["init", "-q"], { cwd: monoRoot });
    execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: monoRoot });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: monoRoot });
    await writeFile(path.join(subApp, "README.md"), "# app\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: monoRoot });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: monoRoot });
    execFileSync("git", ["worktree", "add", "-q", "-b", "wt-branch", linkedWt], { cwd: monoRoot });

    const store = openSessionStore(dataDir);
    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
    });

    // Remembering a monorepo subdirectory must NOT collapse to monoRoot.
    const afterSub = await catalog.remember(subApp);
    assert.deepEqual(
      afterSub.map((e) => e.path),
      [path.resolve(subApp)],
    );

    // Remembering a linked git worktree collapses to the primary repo root.
    const afterWt = await catalog.remember(linkedWt);
    const canonicalMono = await realpath(monoRoot);
    assert.equal(afterWt.length, 2);
    assert.equal(
      normalizeWorkspaceCatalogKey(afterWt[0]!.path),
      normalizeWorkspaceCatalogKey(canonicalMono),
    );
    assert.equal(
      normalizeWorkspaceCatalogKey(afterWt[1]!.path),
      normalizeWorkspaceCatalogKey(subApp),
    );

    // Forgetting the monorepo subdirectory leaves monoRoot intact.
    const afterForgetSub = await catalog.forget(subApp);
    assert.equal(afterForgetSub.length, 1);
    assert.equal(
      normalizeWorkspaceCatalogKey(afterForgetSub[0]!.path),
      normalizeWorkspaceCatalogKey(canonicalMono),
    );

    // Forgetting via the linked worktree removes the primary repo root.
    const afterForgetWt = await catalog.forget(linkedWt);
    assert.deepEqual(afterForgetWt, []);
  });

  it("serializes concurrent notifyIfChanged calls so stale async completions never overwrite newer lists", async () => {
    const root = await makeTempDir("spirit-ws-catalog-notify-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const wsA = path.join(root, "alpha");
    const wsB = path.join(root, "beta");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
    ]);

    const store = openSessionStore(dataDir);
    const broadcasts: string[][] = [];
    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
      onChanged: (entries) => broadcasts.push(entries.map((e) => e.label)),
    });

    // Delay the first list() call so a second notifyIfChanged() overlaps with it.
    const realList = catalog.list.bind(catalog);
    let callIndex = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    catalog.list = async () => {
      const idx = ++callIndex;
      if (idx === 1) {
        firstStarted();
        await firstGate;
        return [{ path: path.resolve(wsA), label: "alpha" }];
      }
      if (idx === 2) {
        return [
          { path: path.resolve(wsA), label: "alpha" },
          { path: path.resolve(wsB), label: "beta" },
        ];
      }
      return realList();
    };

    const p1 = catalog.notifyIfChanged();
    await firstStartedPromise;
    const p2 = catalog.notifyIfChanged();
    releaseFirst();
    await Promise.all([p1, p2]);

    assert.deepEqual(broadcasts, [["alpha"], ["alpha", "beta"]]);
  });

  it("preserves POSIX and Windows roots and gates case folding by platform", () => {
    assert.equal(normalizeWorkspaceCatalogKey("/", "linux"), "/");
    assert.equal(normalizeWorkspaceCatalogKey("///", "darwin"), "/");
    assert.equal(normalizeWorkspaceCatalogKey("C:/", "win32"), "c:/");
    assert.equal(normalizeWorkspaceCatalogKey("C:\\", "win32"), "c:/");
    assert.equal(normalizeWorkspaceCatalogKey("C:\\", "linux"), "C:/");

    assert.equal(deriveWorkspaceCatalogLabel("/"), "/");
    assert.equal(deriveWorkspaceCatalogLabel("///"), "/");
    assert.equal(deriveWorkspaceCatalogLabel("C:/"), "C:/");
    assert.equal(deriveWorkspaceCatalogLabel("C:\\"), "C:/");
    assert.equal(deriveWorkspaceCatalogLabel("/Users/dev/project/"), "project");

    // Linux preserves case; darwin and win32 fold case.
    assert.notEqual(
      normalizeWorkspaceCatalogKey("/Repo/App", "linux"),
      normalizeWorkspaceCatalogKey("/repo/app", "linux"),
    );
    assert.equal(
      normalizeWorkspaceCatalogKey("/Repo/App", "darwin"),
      normalizeWorkspaceCatalogKey("/repo/app", "darwin"),
    );
    assert.equal(
      normalizeWorkspaceCatalogKey("C:\\Repo\\App\\", "win32"),
      normalizeWorkspaceCatalogKey("c:/repo/app", "win32"),
    );
  });

  it("deduplicates repeated session workspace roots while preserving first-seen order", async () => {
    const root = await makeTempDir("spirit-ws-catalog-dedup-");
    const dataDir = path.join(root, "data");
    const fakeHome = path.join(root, "home");
    const wsA = path.join(root, "alpha");
    const wsB = path.join(root, "beta");
    await Promise.all([
      mkdir(dataDir, { recursive: true }),
      mkdir(fakeHome, { recursive: true }),
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
    ]);

    const store = openSessionStore(dataDir);
    store.transaction(() => {
      for (let i = 0; i < 40; i += 1) {
        const id = createSessionId();
        store.createSession({
          id,
          kind: "default",
          workspaceRoot: i % 2 === 0 ? wsA : `${wsB}/`,
        });
        store.updateSession(id, { initialized: true, updatedAtUnixMs: 10_000 - i });
      }
    });

    const catalog = new WorkspaceCatalogService({
      spiritDataDir: dataDir,
      store,
      getHomeDir: () => fakeHome,
    });
    const entries = await catalog.list();
    assert.deepEqual(entries, [
      { path: path.resolve(wsA), label: "alpha" },
      { path: path.resolve(wsB), label: "beta" },
    ]);
  });
});
