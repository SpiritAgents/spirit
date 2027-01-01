import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import {
  DevelopmentPackageBuildQueue,
  buildPackageDependencyMap,
  computeTopologicalWaves,
} from "../scripts/watch-packages.mjs";
import {
  developmentBuildClosure,
  developmentPackageBuildOrder,
} from "../scripts/dev-reload-graph.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("computeTopologicalWaves groups independent packages and breaks cycles deterministically", () => {
  const waves = computeTopologicalWaves(["a", "b", "c", "d", "e"], {
    a: [],
    b: ["a"],
    c: ["a"],
    d: ["b", "c"],
    e: [],
  });
  assert.deepEqual(waves, [["a", "e"], ["b", "c"], ["d"]]);

  const cyclicWaves = computeTopologicalWaves(["root", "x", "y"], {
    root: [],
    x: ["root", "y"],
    y: ["x"],
  });
  assert.deepEqual(cyclicWaves, [["root"], ["x"], ["y"]]);
});

test("DevelopmentPackageBuildQueue builds independent packages concurrently while respecting DAG order and concurrency limit", async () => {
  const order = ["core", "ext-a", "ext-b", "ext-c", "ext-d", "host"];
  const dependencies = {
    core: [],
    "ext-a": ["core"],
    "ext-b": ["core"],
    "ext-c": ["core"],
    "ext-d": ["core"],
    host: ["ext-a", "ext-b", "ext-c", "ext-d"],
  };

  let active = 0;
  let maxActive = 0;
  const startedAt = new Map();
  const finishedAt = new Map();
  let tick = 0;
  let settledBuilt = null;

  const queue = new DevelopmentPackageBuildQueue({
    order,
    dependencies,
    concurrency: 2,
    debounceMs: 5,
    build: async (name) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      startedAt.set(name, ++tick);
      await new Promise((resolve) => setTimeout(resolve, 15));
      finishedAt.set(name, ++tick);
      active -= 1;
    },
    onIdle: async (built) => {
      settledBuilt = built;
    },
    onError: (error) => {
      throw error;
    },
  });

  for (const name of order) queue.schedule(name);
  await new Promise((resolve) => {
    const check = () => (settledBuilt ? resolve() : setTimeout(check, 5));
    check();
  });
  queue.close();

  assert.equal(maxActive, 2);
  assert.deepEqual(settledBuilt, order);
  for (const ext of ["ext-a", "ext-b", "ext-c", "ext-d"]) {
    assert.ok(startedAt.get(ext) > finishedAt.get("core"), `${ext} started before core finished`);
    assert.ok(startedAt.get("host") > finishedAt.get(ext), `host started before ${ext} finished`);
  }
});

test("DevelopmentPackageBuildQueue re-queues failed and unstarted downstream packages on failure", async () => {
  const order = ["core", "ext-a", "ext-b", "host"];
  const dependencies = {
    core: [],
    "ext-a": ["core"],
    "ext-b": ["core"],
    host: ["ext-a", "ext-b"],
  };

  let failExtA = true;
  const errors = [];
  let idleCalls = 0;
  let builtInIdle = [];
  const attempts = new Map();

  const queue = new DevelopmentPackageBuildQueue({
    order,
    dependencies,
    concurrency: 2,
    debounceMs: 5,
    build: async (name) => {
      attempts.set(name, (attempts.get(name) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, name === "ext-b" ? 20 : 5));
      if (name === "ext-a" && failExtA) {
        throw new Error("boom");
      }
    },
    onIdle: async (built) => {
      idleCalls += 1;
      builtInIdle = built;
    },
    onError: (error, name) => {
      errors.push([name, error.message]);
    },
  });

  for (const name of order) queue.schedule(name);
  await queue.drain();

  assert.equal(idleCalls, 0);
  assert.deepEqual(errors, [["ext-a", "boom"]]);
  assert.equal(attempts.get("host") ?? 0, 0);

  // Retry after fixing ext-a: core & ext-b already succeeded, only ext-a and host run.
  failExtA = false;
  await queue.drain();
  queue.close();

  assert.equal(idleCalls, 1);
  assert.deepEqual(builtInIdle, order);
  assert.equal(attempts.get("core"), 1);
  assert.equal(attempts.get("ext-b"), 1);
  assert.equal(attempts.get("ext-a"), 2);
  assert.equal(attempts.get("host"), 1);
});

test("buildPackageDependencyMap wires extension packages as dependencies of @spiritagent/extensions", () => {
  const order = developmentPackageBuildOrder(repoRoot);
  const deps = buildPackageDependencyMap(repoRoot, order);
  const extensionsDeps = deps.get("@spiritagent/extensions");
  assert.ok(extensionsDeps, "expected @spiritagent/extensions in dependency map");
  assert.ok(extensionsDeps.has("@spiritagent/provider-openai"));
  assert.ok(extensionsDeps.has("@spiritagent/exa"));
  assert.ok(deps.get("@spiritagent/provider-openai")?.has("@spiritagent/provider"));

  // Transitive dependency must be preserved when an intermediate package is omitted from the batch.
  const partialWaves = computeTopologicalWaves(
    ["@spiritagent/provider", "@spiritagent/remote-control"],
    deps,
  );
  assert.deepEqual(partialWaves, [["@spiritagent/provider"], ["@spiritagent/remote-control"]]);
});

test("DevelopmentPackageBuildQueue preserves transitive order in partial batches and re-drains edits saved during a failing wave", async () => {
  const dependencies = {
    a: [],
    b: ["a"],
    c: ["b"],
  };
  const waves = computeTopologicalWaves(["a", "c"], dependencies);
  assert.deepEqual(waves, [["a"], ["c"]]);

  // Verify saving a fix while a failing sibling wave is still draining triggers a follow-up build.
  let failA = true;
  let idleBuilt = null;
  let attemptsA = 0;
  const parallelOrder = ["a", "b"];
  const parallelDeps = { a: [], b: [] };

  const queue = new DevelopmentPackageBuildQueue({
    order: parallelOrder,
    dependencies: parallelDeps,
    concurrency: 2,
    debounceMs: 5,
    build: async (name) => {
      if (name === "a") {
        attemptsA += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (failA) {
          throw new Error("syntax error");
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    },
    onIdle: async (built) => {
      idleBuilt = built;
    },
    onError: () => {},
  });

  queue.schedule("a");
  queue.schedule("b");
  // Simulate saving a fix at 12ms (after `a` failed at 5ms, while `b` still runs until 40ms)
  // so the 5ms debounce timer fires at ~17ms while `running === true`.
  setTimeout(() => {
    failA = false;
    queue.schedule("a");
  }, 12);
  await queue.drain();

  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 500;
    const poll = () => {
      if (idleBuilt !== null) resolve();
      else if (Date.now() > deadline) reject(new Error("timed out waiting for rescheduled drain"));
      else setTimeout(poll, 10);
    };
    poll();
  });
  queue.close();

  assert.equal(attemptsA, 2);
  assert.deepEqual(idleBuilt, ["a", "b"]);
});

test("development rebuilds follow the current extension manifests and peer dependencies", () => {
  const root = mkdtempSync(path.join(tmpdir(), "spirit-dev-reload-"));
  function writeManifest(dir, manifest) {
    const folder = path.join(root, dir);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifest));
  }
  const api = "@spiritagent/api";
  const provider = "@spiritagent/provider-demo";
  const feature = "@spiritagent/feature";
  const registry = "@spiritagent/extensions";
  const closure = () => [...developmentBuildClosure([api], root)];
  try {
    writeManifest("packages/api", { name: api });
    writeManifest("extensions/providers/demo", { name: provider });
    writeManifest("extensions/feature", {
      name: feature,
      dependencies: { [provider]: "workspace:*" },
    });
    assert.deepEqual(closure(), [api]);

    writeManifest("extensions/providers/demo", {
      name: provider,
      peerDependencies: { [api]: "workspace:*" },
    });
    assert.deepEqual(closure(), [api, feature, provider, registry]);

    const manifest = path.join(root, "extensions/providers/demo/package.json");
    writeFileSync(manifest, "{");
    assert.throws(closure, SyntaxError);
    writeManifest("extensions/providers/demo", { name: provider });
    assert.deepEqual(closure(), [api]);

    unlinkSync(manifest);
    assert.throws(closure, { code: "ENOENT" });
    writeManifest("extensions/feature", { name: feature });
    assert.deepEqual([...developmentBuildClosure([provider], root)], [provider]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
