import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { join } from "node:path";
import { getEventListeners } from "node:events";
import { test, vi } from "vitest";
import * as installation from "./install.js";
import { strToU8, zipSync } from "fflate";

import {
  createExecutionGate,
  createExtensionWorkspace,
  writePreparedExtension,
  preparedExtensionFiles,
  type ExtensionPackageSpec,
} from "./test-fixtures/prepared-extension.js";

import {
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  type HostExtensionManager,
} from "./index.js";

const RUNTIME_TRACE_GLOBAL = "__spiritExtensionExportsApiTrace";

function buildExtensionArchiveBase64(spec: ExtensionPackageSpec): string {
  const files = Object.entries(preparedExtensionFiles(spec)).map(([path, contents]) => [
    path,
    strToU8(contents),
  ]);
  return Buffer.from(zipSync(Object.fromEntries(files))).toString("base64");
}

async function withWorkspace(
  fn: (ctx: {
    spiritDataDir: string;
    preparedRoot: string;
    manager: HostExtensionManager;
    trace: string[];
    install: (spec: ExtensionPackageSpec, replaceExisting?: boolean) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const trace: string[] = [];
  (globalThis as Record<string, unknown>)[RUNTIME_TRACE_GLOBAL] = trace;
  const manager = createHostExtensionManager({ spiritDataDir });
  let counter = 0;

  const install = async (spec: ExtensionPackageSpec, replaceExisting = false): Promise<string> => {
    const dir = join(preparedRoot, `${spec.name}-${++counter}`);
    await writePreparedExtension(dir, spec);
    const installed = await manager.installPreparedDirectory({
      preparedDirectoryPath: dir,
      replaceExisting,
    });
    return installed.id;
  };

  try {
    await fn({ spiritDataDir, preparedRoot, manager, trace, install });
  } finally {
    await manager.deactivateAll().catch(() => undefined);
    delete (globalThis as Record<string, unknown>)[RUNTIME_TRACE_GLOBAL];
  }
}

function actionManifest(...actions: string[]) {
  return {
    requestedCapabilities: ["secret-storage"],
    secretSlots: ["dummy"],
    contributes: {
      authorizations: actions.map((id) => ({ id, action: id, secretSlots: ["dummy"] })),
    },
  };
}

function graphNode(name: string, consumes: Record<string, unknown> = {}): ExtensionPackageSpec {
  return {
    name,
    manifest: { exports: { [`graph.${name}`]: { version: "1.0.0" } }, consumes },
    mainCode: `export function activate(context) {
      globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:${name}");
      return {
        exports: { "graph.${name}": {} },
        dispose() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:${name}:aborted=" + context.signal.aborted);
        },
      };
    }`,
  };
}

test("topological activation resolves provider exports before consumer activates and exposes version", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    await install({
      name: "provider-a",
      manifest: {
        exports: { "acme.math": { version: "1.4.2" } },
      },
      mainCode: `export function activate() {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider-a");
        return {
          exports: {
            "acme.math": {
              add(a, b) {
                return a + b;
              },
            },
          },
        };
      }`,
    });

    const consumerId = await install({
      name: "consumer-b",
      manifest: {
        ...actionManifest("probe"),
        consumes: { "acme.math": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        const math = context.apis.get("acme.math");
        const version = context.apis.getVersion("acme.math");
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:consumer-b:" + version + ":" + math.add(2, 3));
        return {
          actions: {
            probe(actionCtx) {
              const api = actionCtx.apis.get("acme.math");
              return { sum: api.add(10, 5), version: actionCtx.apis.getVersion("acme.math") };
            },
          },
        };
      }`,
    });

    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider-a", "activate:consumer-b:1.4.2:5"]);

    const actionResult = await manager.invokeAction({
      extensionId: consumerId,
      actionId: "probe",
      host: {},
    });
    assert.deepEqual(actionResult, { sum: 15, version: "1.4.2" });
  });
});

test("selects highest compatible semver version across providers and tie-breaks deterministically by id", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    for (const [id, version] of [
      ["v1-low", "1.2.0"],
      ["v1-high-b", "1.9.0"],
      ["v1-high-a", "1.9.0"],
      ["v2-incompatible", "2.0.0"],
    ] as const) {
      await install({
        name: `provider-${id}`,
        manifest: { exports: { "acme.store": { version } } },
        mainCode: `export function activate() {
          return { exports: { "acme.store": { id: "${id}" } } };
        }`,
      });
    }

    const consumerId = await install({
      name: "consumer-picker",
      manifest: {
        consumes: { "acme.store": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        const store = context.apis.get("acme.store");
        globalThis.${RUNTIME_TRACE_GLOBAL}.push(store.id + "@" + context.apis.getVersion("acme.store"));
      }`,
    });

    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["v1-high-a@1.9.0"]);
  });
});

test("throws clear errors for missing required API and incompatible provider versions", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const consumerId = await install({
      name: "consumer-strict",
      manifest: {
        consumes: { "acme.engine": "^2.0.0" },
      },
      mainCode: `export function activate() {}`,
    });

    await assert.rejects(
      () => manager.run({ id: consumerId, host: {} }),
      /Missing required extension API "acme\.engine" \(range "\^2\.0\.0"\)/,
    );

    await install({
      name: "provider-old",
      manifest: {
        exports: { "acme.engine": { version: "1.5.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.engine": {} } };
      }`,
    });

    await assert.rejects(
      () => manager.run({ id: consumerId, host: {} }),
      /Incompatible version for required extension API "acme\.engine" \(required "\^2\.0\.0", available: personal\/provider-old@1\.5\.0\)/,
    );
  });
});

test("optional dependencies degrade to undefined and support late resolve() after provider is enabled", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const providerId = await install({
      name: "provider-opt",
      manifest: {
        exports: { "acme.optional": { version: "1.1.0" } },
      },
      mainCode: `export function activate() {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider-opt");
        return {
          exports: { "acme.optional": { ping: () => "pong" } },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:provider-opt");
          },
        };
      }`,
    });
    await manager.setEnabled(providerId, false);

    const consumerId = await install({
      name: "consumer-opt",
      manifest: {
        ...actionManifest("late"),
        consumes: {
          "acme.optional": { range: "^1.0.0", optional: true },
          "acme.incompatible": { range: "^3.0.0", optional: true },
        },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push(
          "activate:consumer-opt:" + String(context.apis.get("acme.optional")) + ":" + String(context.apis.getVersion("acme.optional"))
        );
        return {
          actions: {
            async late(actionCtx) {
              const resolved = await actionCtx.apis.resolve("acme.optional");
              return {
                ping: resolved?.ping(),
                syncPresent: actionCtx.apis.get("acme.optional") !== undefined,
                version: actionCtx.apis.getVersion("acme.optional"),
              };
            },
          },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:consumer-opt");
          },
        };
      }`,
    });

    await install({
      name: "provider-incompat",
      manifest: {
        exports: { "acme.incompatible": { version: "1.0.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.incompatible": {} } };
      }`,
    });

    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:consumer-opt:undefined:undefined"]);

    await manager.setEnabled(providerId, true);
    const lateResult = await manager.invokeAction({
      extensionId: consumerId,
      actionId: "late",
      host: {},
    });
    assert.deepEqual(lateResult, { ping: "pong", syncPresent: true, version: "1.1.0" });

    await manager.setEnabled(providerId, false);
    const unavailable = await manager.invokeAction({
      extensionId: consumerId,
      actionId: "late",
      host: {},
    });
    assert.deepEqual(unavailable, { ping: undefined, syncPresent: false, version: undefined });
    assert.deepEqual(trace, [
      "activate:consumer-opt:undefined:undefined",
      "activate:provider-opt",
      "dispose:provider-opt",
    ]);
  });
});

test("watched optional APIs reconnect per consumer without disposing unrelated features", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const consumerId = await install({
      name: "watcher",
      manifest: {
        ...actionManifest("count"),
        consumes: { "shared.events": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate(context) {
        let count = 0;
        context.apis.watch("shared.events", (api) => {
          count++;
          globalThis.${RUNTIME_TRACE_GLOBAL}.push(api ? "bound:" + api.id : "unavailable");
        });
        return { actions: { count: () => count } };
      }`,
    });
    const count = () =>
      manager.invokeAction({ extensionId: consumerId, actionId: "count", host: {} });
    assert.equal(await count(), 1);
    const provider = (version: string): ExtensionPackageSpec => ({
      name: "source",
      version,
      manifest: { exports: { "shared.events": { version }, "shared.info": { version } } },
      mainCode: `export function activate(context) {
        return { exports: {
          "shared.events": context.apis.scoped(({ extensionId, signal }) => {
            signal.addEventListener("abort", () => globalThis.${RUNTIME_TRACE_GLOBAL}.push("aborted"));
            return { id: extensionId };
          }),
          "shared.info": { version: "${version}" },
        } };
      }`,
    });
    const providerId = await install(provider("1.0.0"));
    assert.equal(await count(), 2);
    assert.equal(await manager.resolveApi("shared.events", "^1.0.0", {}), undefined);
    assert.deepEqual(await manager.resolveApi("shared.info", "^1.0.0", {}), { version: "1.0.0" });
    await manager.setEnabled(providerId, false);
    assert.equal(await count(), 3);
    assert.equal(await manager.resolveApi("shared.info", "^1.0.0", {}), undefined);
    await manager.setEnabled(providerId, true);
    await manager.refreshContributionPoints();
    assert.equal(await count(), 4);
    await install(provider("1.1.0"), true);
    assert.equal(await count(), 6);
    await manager.remove(consumerId);
    assert.deepEqual(trace, [
      "unavailable",
      "bound:personal/watcher",
      "aborted",
      "unavailable",
      "bound:personal/watcher",
      "aborted",
      "unavailable",
      "bound:personal/watcher",
      "aborted",
    ]);
  });
});

test("a provider installed during consumer activation reaches late subscribers", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const gate = createExecutionGate();
    const consumerId = await install({
      name: "subscriber",
      manifest: { consumes: { "graph.source": { range: "^1.0.0", optional: true } } },
      mainCode: `export async function activate(context) {
        await context.host.wait();
        context.apis.watch("graph.source", (api) => {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push(api ? "bound" : "unavailable");
        });
      }`,
    });
    const activation = manager.run({ id: consumerId, host: { wait: gate.wait } });
    await gate.entered;
    await install(graphNode("source"));
    gate.release();
    await activation;
    assert.deepEqual(trace, ["unavailable", "activate:source", "bound"]);
  });
});

test.each([
  { state: "active", cancel: "refresh" },
  { state: "activating", cancel: "refresh" },
  { state: "activating", cancel: "startup" },
])(
  "cancelling $cancel aborts a late provider for an $state consumer and allows retry",
  async ({ state, cancel }) => {
    await withWorkspace(async ({ manager, spiritDataDir, preparedRoot, trace, install }) => {
      const subscriber = createExecutionGate();
      const provider = createExecutionGate();
      const startup = new AbortController();
      const catalog = new AbortController();
      const id = await install({
        name: "subscriber",
        manifest: {
          ...actionManifest("retry"),
          consumes: { "graph.source": { range: "^1.0.0", optional: true } },
        },
        mainCode: `export async function activate(context) {
          await context.host.wait();
          context.apis.watch("graph.source", api => globalThis.${RUNTIME_TRACE_GLOBAL}.push(api ?? "missing"));
          return { actions: { retry: () => context.apis.resolve("graph.source") } };
        }`,
      });
      let providerSignal: AbortSignal | undefined;
      const activation = manager.run({
        id,
        signal: startup.signal,
        host: {
          wait: subscriber.wait,
          waitForAbort(signal: AbortSignal) {
            providerSignal = signal;
            signal.addEventListener("abort", provider.release, { once: true });
            return provider.wait();
          },
        },
      });
      await subscriber.entered;
      if (state === "active") {
        subscriber.release();
        await activation;
        startup.abort();
      }

      // Marketplace installation changes the catalog before the manager is refreshed.
      const preparedDirectoryPath = await writePreparedExtension(join(preparedRoot, "source"), {
        name: "source",
        manifest: { exports: { "graph.source": { version: "1.0.0" } } },
        mainCode: `export async function activate(context) {
          await context.host.waitForAbort(context.signal);
          return {
            exports: { "graph.source": "bound" },
            dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("disposed"); }
          };
        }`,
      });
      await installPreparedExtensionDirectory({ spiritDataDir }, { preparedDirectoryPath });
      const refresh = manager.refreshContributionPoints(catalog.signal);
      if (state === "activating") {
        await refresh;
        subscriber.release();
      }
      await provider.entered;
      try {
        if (cancel === "refresh") catalog.abort();
        else startup.abort();
        assert.ok(providerSignal?.aborted);
      } finally {
        provider.release();
        await Promise.all([refresh, activation]);
      }
      assert.deepEqual(trace, ["missing", "disposed"]);
      startup.abort();
      const retry = await manager.invokeAction({ extensionId: id, actionId: "retry", host: {} });
      assert.equal(retry, "bound");
      assert.deepEqual(trace, ["missing", "disposed", "bound"]);
    });
  },
);

test("optional provider activation failure logs warning and degrades to undefined", async () => {
  await withWorkspace(async ({ manager, install, trace }) => {
    const errors: unknown[][] = [];
    await install({
      name: "broken-opt-provider",
      manifest: {
        exports: { "acme.flaky": { version: "1.0.0" } },
      },
      mainCode: `export function activate() { throw new Error("provider boom"); }`,
    });
    const consumerId = await install({
      name: "resilient-consumer",
      manifest: {
        consumes: { "acme.flaky": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("flaky=" + String(context.apis.get("acme.flaky")));
      }`,
    });

    await manager.run({
      id: consumerId,
      host: {},
      logger: {
        log() {},
        error(...args) {
          errors.push(args);
        },
      },
    });
    assert.deepEqual(trace, ["flaky=undefined"]);
    assert.ok(errors.length >= 1);
  });
});

test("watchers recover when an optional provider retries without a manifest change", async () => {
  await withWorkspace(async ({ manager, install, trace }) => {
    const provider = await install({
      name: "recoverable",
      manifest: { exports: { "graph.source": { version: "1.0.0" } } },
      mainCode: `export function activate(context) {
        if (!context.host.ready) throw new Error("Not ready");
        return { exports: { "graph.source": "bound" } };
      }`,
    });
    const subscriber = await install({
      name: "observer",
      manifest: { consumes: { "graph.source": { range: "^1.0.0", optional: true } } },
      mainCode: `export function activate(context) {
        context.apis.watch("graph.source", (value) => globalThis.${RUNTIME_TRACE_GLOBAL}.push(value ?? "missing"));
      }`,
    });
    await manager.run({ id: subscriber, host: {} });
    assert.deepEqual(trace, ["missing"]);
    await manager.run({ id: provider, host: { ready: true } });
    await vi.waitFor(() => assert.deepEqual(trace, ["missing", "bound"]));
  });
});

test("work scheduled during activation can re-enter the provider once activation has finished", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const id = await install({
      name: "reentrant",
      manifest: { exports: { "graph.source": { version: "1.0.0" } } },
      mainCode: `export function activate(context) {
        context.host.schedule();
        return { exports: { "graph.source": "ready" } };
      }`,
    });
    const gate = createExecutionGate();
    let result: Promise<unknown> | undefined;
    await manager.run({
      id,
      host: {
        schedule() {
          result = gate.wait().then(() => manager.resolveApi("graph.source", "^1.0.0", {}));
        },
      },
    });
    gate.release();
    assert.equal(await result, "ready");
  });
});

test("aborting startup cancels the pending dependency and disposes its resources", async () => {
  await withWorkspace(async ({ manager, install, trace }) => {
    const controller = new AbortController();
    const gate = createExecutionGate();
    await install({
      name: "delayed",
      manifest: { exports: { "graph.wait": { version: "1.0.0" } } },
      mainCode: `export async function activate(context) {
        context.host.entered();
        await new Promise(resolve => context.signal.addEventListener("abort", resolve, {once:true}));
        return {
          exports: { "graph.wait": {} },
          dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("disposed"); }
        };
      }`,
    });
    const id = await install(graphNode("startup", { "graph.wait": "^1.0.0" }));
    const run = manager.run({ id, host: { entered: gate.wait }, signal: controller.signal });
    await gate.entered;
    controller.abort();
    await assert.rejects(run, { name: "AbortError" });
    await assert.rejects(manager.run({ id, host: {}, signal: controller.signal }), {
      name: "AbortError",
    });
    assert.deepEqual(trace, ["disposed"]);
  });
});

test("cancelling during module import skips activation after top-level await", async () => {
  await withWorkspace(async ({ manager, install, trace }) => {
    const gate = createExecutionGate();
    const controller = new AbortController();
    const id = await install({
      name: "delayed-import",
      mainCode: `await globalThis.__spiritWaitForModuleImport();
        export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activated");
        }`,
    });
    vi.stubGlobal("__spiritWaitForModuleImport", gate.wait);
    try {
      const run = manager.run({ id, host: {}, signal: controller.signal });
      await gate.entered;
      controller.abort();
      gate.release();
      await assert.rejects(run, { name: "AbortError" });
      assert.deepEqual(trace, []);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

test("a cancelled startup waiter leaves the original activation in service", async () => {
  await withWorkspace(async ({ manager, install, trace }) => {
    const gate = createExecutionGate();
    const id = await install({
      name: "shared",
      mainCode: `export async function activate(context) {
        await context.host.wait();
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("ready");
      }`,
    });
    const owner = manager.run({ id, host: { wait: gate.wait } });
    await gate.entered;
    const controller = new AbortController();
    const waiter = manager.run({ id, host: {}, signal: controller.signal });
    try {
      await vi.waitFor(() => assert.ok(getEventListeners(controller.signal, "abort").length));
      controller.abort();
      await assert.rejects(waiter, { name: "AbortError" });
    } finally {
      gate.release();
      await owner;
    }
    await manager.run({ id, host: {} });
    assert.deepEqual(trace, ["ready"]);
  });
});

test("undeclared API lookup throws on access and subscription", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const actions = ["try-get", "try-version", "try-resolve", "try-watch"];
    const extId = await install({
      name: "undeclared-reader",
      manifest: actionManifest(...actions),
      mainCode: `export function activate() {
        return {
          actions: {
            "try-get": (ctx) => ctx.apis.get("acme.secret"),
            "try-version": (ctx) => ctx.apis.getVersion("acme.secret"),
            "try-resolve": (ctx) => ctx.apis.resolve("acme.secret"),
            "try-watch": (ctx) => ctx.apis.watch("acme.secret", () => {}),
          },
        };
      }`,
    });

    for (const actionId of actions) {
      await assert.rejects(
        () => manager.invokeAction({ extensionId: extId, actionId, host: {} }),
        /cannot access undeclared extension API "acme\.secret"/,
      );
    }
  });
});

test("provider omitting declared export from activate() return throws clearly and disposes", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const providerId = await install({
      name: "missing-export-provider",
      manifest: {
        exports: { "acme.promised": { version: "1.0.0" } },
      },
      mainCode: `export function activate() {
        return {
          exports: {},
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("disposed-broken-provider");
          },
        };
      }`,
    });

    const consumerId = await install({
      name: "consumer-of-broken",
      manifest: {
        consumes: { "acme.promised": "^1.0.0" },
      },
      mainCode: `export function activate() {}`,
    });

    await assert.rejects(
      () => manager.run({ id: providerId, host: {} }),
      /declares exported API "acme\.promised" in its manifest, but activate\(\) did not return exports\["acme\.promised"\]/,
    );
    assert.deepEqual(trace, ["disposed-broken-provider"]);

    await assert.rejects(
      () => manager.run({ id: consumerId, host: {} }),
      /declares exported API "acme\.promised" in its manifest, but activate\(\) did not return exports\["acme\.promised"\]/,
    );
  });
});

test("detects a direct cycle through an optional dependency", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install(graphNode("cycle-a", { "graph.cycle-b": "^1.0.0" }));
    await install(graphNode("cycle-b", { "graph.cycle-a": { range: "^1.0.0", optional: true } }));
    await assert.rejects(
      () => manager.run({ id: aId, host: {} }),
      /personal\/cycle-a -> personal\/cycle-b -> personal\/cycle-a/,
    );
  });
});

test("reports the entire transitive cycle", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install(graphNode("tri-a", { "graph.tri-b": "^1.0.0" }));
    await install(graphNode("tri-b", { "graph.tri-c": "^1.0.0" }));
    await install(graphNode("tri-c", { "graph.tri-a": "^1.0.0" }));
    await assert.rejects(
      () => manager.run({ id: aId, host: {} }),
      /personal\/tri-a -> personal\/tri-b -> personal\/tri-c -> personal\/tri-a/,
    );
  });
});

test.each(["disable", "remove", "deactivateAll"])(
  "%s aborts and disposes dependents before providers",
  async (operation) => {
    await withWorkspace(async ({ manager, trace, install }) => {
      const aId = await install(graphNode("chain-a"));
      await install(graphNode("chain-b", { "graph.chain-a": "^1.0.0" }));
      const cId = await install(graphNode("chain-c", { "graph.chain-b": "^1.0.0" }));

      await manager.run({ id: cId, host: {} });
      assert.deepEqual(trace, ["activate:chain-a", "activate:chain-b", "activate:chain-c"]);
      trace.length = 0;
      if (operation === "disable") await manager.setEnabled(aId, false);
      else if (operation === "remove") await manager.remove(aId);
      else await manager.deactivateAll();
      assert.deepEqual(trace, [
        "dispose:chain-c:aborted=true",
        "dispose:chain-b:aborted=true",
        "dispose:chain-a:aborted=true",
      ]);
    });
  },
);

test("hot-reload via importArchive and replaceExisting cascades teardown to active dependents immediately", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    function provider(version: string, value: string): ExtensionPackageSpec {
      return {
        name: "hot-provider",
        version,
        manifest: { exports: { "hot.api": { version } } },
        mainCode: `export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider@${version}");
          return {
            exports: { "hot.api": { value: () => "${value}" } },
            dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:provider@${version}"); },
          };
        }`,
      };
    }
    await manager.importArchive({
      archiveBase64: buildExtensionArchiveBase64(provider("1.0.0", "v1")),
      fileName: "hot-provider-1.0.0.zip",
    });

    const consumerId = await install({
      name: "hot-consumer",
      manifest: {
        consumes: { "hot.api": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        const api = context.apis.get("hot.api");
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:consumer:" + api.value() + ":" + context.apis.getVersion("hot.api"));
        return {
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:consumer");
          },
        };
      }`,
    });

    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider@1.0.0", "activate:consumer:v1:1.0.0"]);

    trace.length = 0;
    await manager.importArchive({
      archiveBase64: buildExtensionArchiveBase64(provider("1.2.0", "v2")),
      fileName: "hot-provider-1.2.0.zip",
    });
    assert.deepEqual(trace, ["dispose:consumer", "dispose:provider@1.0.0"]);

    trace.length = 0;
    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider@1.2.0", "activate:consumer:v2:1.2.0"]);

    trace.length = 0;
    await install(provider("1.3.0", "v3"), true);
    assert.deepEqual(trace, ["dispose:consumer", "dispose:provider@1.2.0"]);

    trace.length = 0;
    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider@1.3.0", "activate:consumer:v3:1.3.0"]);
  });
});

test("diamond dependency graph tears down in strict reverse topological order", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const aId = await install(graphNode("diamond-a"));
    await install(graphNode("diamond-b", { "graph.diamond-a": "^1.0.0" }));
    await install(graphNode("diamond-c", { "graph.diamond-a": "^1.0.0" }));
    const dId = await install(
      graphNode("diamond-d", { "graph.diamond-b": "^1.0.0", "graph.diamond-c": "^1.0.0" }),
    );

    await manager.run({ id: dId, host: {} });
    trace.length = 0;
    await manager.setEnabled(aId, false);
    assert.equal(trace[0], "dispose:diamond-d:aborted=true");
    assert.deepEqual(trace.slice(1, -1).sort(), [
      "dispose:diamond-b:aborted=true",
      "dispose:diamond-c:aborted=true",
    ]);
    assert.equal(trace.at(-1), "dispose:diamond-a:aborted=true");
  });
});

test("detects cycles triggered dynamically via context.apis.resolve() during activate()", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "dyn-a",
      manifest: {
        exports: { "dyn.a": { version: "1.0.0" } },
        consumes: { "dyn.b": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export async function activate(context) {
        await context.host.enablePeer();
        await context.apis.resolve("dyn.b");
        return { exports: { "dyn.a": {} } };
      }`,
    });
    const bId = await install({
      name: "dyn-b",
      manifest: {
        exports: { "dyn.b": { version: "1.0.0" } },
        consumes: { "dyn.a": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate() {
        return { exports: { "dyn.b": {} } };
      }`,
    });
    // Keep the cycle hidden until activate() resolves its optional dependency.
    await manager.setEnabled(bId, false);

    await assert.rejects(
      () =>
        manager.run({
          id: aId,
          host: {
            enablePeer: () => manager.setEnabled(bId, true),
          },
        }),
      /Circular extension dependency detected: personal\/dyn-a -> personal\/dyn-b -> personal\/dyn-a/,
    );
  });
});

test("concurrent teardown preserves reverse topological order, propagates firstError, and rejects late binders", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const { wait, entered, release } = createExecutionGate();
    try {
      const aId = await install({
        name: "conc-a",
        manifest: {
          exports: { "conc.a": { version: "1.0.0" } },
        },
        mainCode: `export function activate() {
          return {
            exports: { "conc.a": { ok: true } },
            dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a");
            },
          };
        }`,
      });
      const bId = await install({
        name: "conc-b",
        manifest: {
          consumes: { "conc.a": "^1.0.0" },
        },
        mainCode: `export function activate(context) {
          return {
            async dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:start");
              await context.host.wait();
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:end");
              throw new Error("dependent B dispose boom");
            },
          };
        }`,
      });
      const cId = await install({
        name: "conc-c",
        manifest: {
          consumes: { "conc.a": "^1.0.0" },
        },
        mainCode: `export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:c");
          return {
            dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:c");
            },
          };
        }`,
      });

      await manager.run({ id: bId, host: { wait } });

      const teardown1 = manager.deactivate(aId);
      await entered;

      const teardown2 = manager.deactivate(aId);
      // Keep A in teardown until C has finished looking up its provider on disk.
      const discovery = vi.spyOn(installation, "listInstalledExtensions");
      const lateConsumer = manager.run({ id: cId, host: {} });
      try {
        await vi.waitFor(() =>
          assert.ok(discovery.mock.settledResults.some((result) => result.type === "fulfilled")),
        );
      } finally {
        discovery.mockRestore();
      }
      assert.deepEqual(trace, ["dispose:b:start"]);

      release();

      const [res1, res2, lateRes] = await Promise.allSettled([teardown1, teardown2, lateConsumer]);
      assert.equal(res1.status, "rejected");
      assert.match(String(res1.reason), /dependent B dispose boom/);
      assert.equal(res2.status, "rejected");
      assert.match(String(res2.reason), /dependent B dispose boom/);
      assert.equal(lateRes.status, "rejected");
      assert.deepEqual(trace, ["dispose:b:start", "dispose:b:end", "dispose:a"]);
    } finally {
      release();
    }
  });
});

test("concurrent stale-version reload awaits old dispose, activates replacement once, and tracks all dependents", async () => {
  await withWorkspace(async ({ spiritDataDir, preparedRoot, manager, trace, install }) => {
    const { wait, entered, release } = createExecutionGate();
    try {
      const aId = await install({
        name: "stale-a",
        version: "1.0.0",
        manifest: {
          exports: { "stale.api": { version: "1.0.0" } },
        },
        mainCode: `export function activate(context) {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:a@1.0.0");
          return {
            exports: { "stale.api": { ver: "v1" } },
            async dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a@1.0.0:start");
              await context.host.wait();
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a@1.0.0:end");
            },
          };
        }`,
      });
      await manager.run({ id: aId, host: { wait } });

      const consumer = (id: string) =>
        install({
          name: `stale-${id}`,
          manifest: { consumes: { "stale.api": "^1.0.0" } },
          mainCode: `export function activate(context) {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:${id}:" + context.apis.get("stale.api").ver);
          return { dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:${id}"); } };
        }`,
        });
      const bId = await consumer("b");
      const cId = await consumer("c");

      // An external update bypasses manager invalidation, leaving A active at its old version.
      const v2Dir = join(preparedRoot, "stale-a-v2");
      await writePreparedExtension(v2Dir, {
        name: "stale-a",
        version: "1.1.0",
        manifest: {
          exports: { "stale.api": { version: "1.1.0" } },
        },
        mainCode: `export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:a@1.1.0");
          return {
            exports: { "stale.api": { ver: "v2" } },
            dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a@1.1.0");
            },
          };
        }`,
      });
      await installPreparedExtensionDirectory(
        { spiritDataDir },
        { preparedDirectoryPath: v2Dir, replaceExisting: true },
      );

      trace.length = 0;
      const runBoth = Promise.all([
        manager.run({ id: bId, host: {} }),
        manager.run({ id: cId, host: {} }),
      ]);
      await entered;
      await Promise.resolve();
      assert.deepEqual(trace, ["dispose:a@1.0.0:start"]);
      release();
      await runBoth;

      assert.deepEqual(trace.slice(0, 3), [
        "dispose:a@1.0.0:start",
        "dispose:a@1.0.0:end",
        "activate:a@1.1.0",
      ]);
      assert.deepEqual(trace.slice(3).sort(), ["activate:b:v2", "activate:c:v2"]);

      trace.length = 0;
      await manager.setEnabled(aId, false);
      assert.equal(trace[trace.length - 1], "dispose:a@1.1.0");
      assert.deepEqual([...trace].sort(), ["dispose:a@1.1.0", "dispose:b", "dispose:c"]);
    } finally {
      release();
    }
  });
});

test("dependent dispose() can still read apis.get() and apis.getVersion() while apis.resolve() rejects with abort", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const aId = await install({
      name: "cleanup-a",
      manifest: {
        exports: { "cleanup.registry": { version: "1.2.3" } },
      },
      mainCode: `export function activate() {
        return {
          exports: {
            "cleanup.registry": {
              unregister(id) {
                globalThis.${RUNTIME_TRACE_GLOBAL}.push("unregister:" + id);
              },
            },
          },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a");
          },
        };
      }`,
    });
    const bId = await install({
      name: "cleanup-b",
      manifest: {
        consumes: { "cleanup.registry": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        return {
          async dispose() {
            const reg = context.apis.get("cleanup.registry");
            const ver = context.apis.getVersion("cleanup.registry");
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:ver=" + String(ver));
            reg?.unregister("b");
            let resolveAborted = false;
            try {
              await context.apis.resolve("cleanup.registry");
            } catch {
              resolveAborted = true;
            }
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:resolveAborted=" + resolveAborted);
          },
        };
      }`,
    });

    await manager.run({ id: bId, host: {} });
    await manager.setEnabled(aId, false);
    assert.deepEqual(trace, [
      "dispose:b:ver=1.2.3",
      "unregister:b",
      "dispose:b:resolveAborted=true",
      "dispose:a",
    ]);
  });
});

test("detects a transitive cycle through a callback from an already active provider", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "als-a",
      manifest: {
        exports: { "als.a": { version: "1.0.0" } },
        consumes: { "als.b": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate(context) {
        return {
          exports: {
            "als.a": {
              async callBackIntoB() {
                await Promise.resolve();
                return context.apis.resolve("als.b");
              },
            },
          },
        };
      }`,
    });
    const bId = await install({
      name: "als-b",
      manifest: {
        exports: { "als.b": { version: "1.0.0" } },
        consumes: { "als.a": "^1.0.0" },
      },
      mainCode: `export async function activate(context) {
        const a = context.apis.get("als.a");
        await a.callBackIntoB();
        return { exports: { "als.b": {} } };
      }`,
    });

    await manager.setEnabled(bId, false);
    await manager.run({ id: aId, host: {} });
    await manager.setEnabled(bId, true);

    await assert.rejects(
      () => manager.run({ id: bId, host: {} }),
      /Circular extension dependency detected: personal\/als-b -> personal\/als-a -> personal\/als-b/,
    );
  });
});

test("missing declared export aborts signal before dispose() and preserves missing-export error if dispose() throws", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const providerId = await install({
      name: "missing-export-throwing-dispose",
      manifest: {
        exports: { "acme.promised": { version: "1.0.0" } },
      },
      mainCode: `export function activate(context) {
        return {
          exports: {},
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:aborted=" + context.signal.aborted);
            throw new Error("secondary dispose failure");
          },
        };
      }`,
    });

    const loggedErrors: unknown[][] = [];
    await assert.rejects(
      () =>
        manager.run({
          id: providerId,
          host: {},
          logger: {
            log() {},
            error(...args) {
              loggedErrors.push(args);
            },
          },
        }),
      /declares exported API "acme\.promised" in its manifest, but activate\(\) did not return exports\["acme\.promised"\]/,
    );
    assert.deepEqual(trace, ["dispose:aborted=true"]);
    assert.ok(loggedErrors.length >= 1);
  });
});
