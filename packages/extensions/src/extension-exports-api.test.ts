import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { strToU8, zipSync } from "fflate";

import { parseExtensionDump } from "@spiritagent/extension-toolkit";
import { localizedTestPackage } from "@spiritagent/extension-toolkit/test-localization";

import {
  buildHostExtensionManifestFromDump,
  createHostExtensionManager,
  installPreparedExtensionDirectory,
  type HostExtensionManager,
} from "./index.js";

const RUNTIME_TRACE_GLOBAL = "__spiritExtensionExportsApiTrace";

interface ExtensionPackageSpec {
  name: string;
  displayName?: string;
  sourceId?: string;
  version?: string;
  manifest: Record<string, unknown>;
  mainCode: string;
}

async function writePreparedExtensionPackage(
  packageDir: string,
  spec: ExtensionPackageSpec,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: spec.name,
        version: spec.version ?? "1.0.0",
        main: "index.mjs",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const dump = {
    schemaVersion: 1,
    name: spec.name,
    version: spec.version ?? "1.0.0",
    sourceId: spec.sourceId ?? "personal",
    ...localizedTestPackage(
      spec.displayName ?? spec.name,
      `${spec.displayName ?? spec.name} extension.`,
      spec.manifest,
    ),
  };
  await mkdir(join(packageDir, ".spirit"), { recursive: true });
  await writeFile(
    join(packageDir, ".spirit", "extension.json"),
    `${JSON.stringify(dump, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(packageDir, "index.mjs"), spec.mainCode, "utf8");
}

function buildExtensionArchiveBase64(spec: ExtensionPackageSpec): string {
  const dump = {
    schemaVersion: 1,
    name: spec.name,
    version: spec.version ?? "1.0.0",
    sourceId: spec.sourceId ?? "personal",
    ...localizedTestPackage(
      spec.displayName ?? spec.name,
      `${spec.displayName ?? spec.name} extension.`,
      spec.manifest,
    ),
  };
  const archive = zipSync({
    "package.json": strToU8(
      JSON.stringify({ name: spec.name, version: spec.version ?? "1.0.0", main: "index.mjs" }),
    ),
    ".spirit/extension.json": strToU8(JSON.stringify(dump)),
    "index.mjs": strToU8(spec.mainCode),
  });
  return Buffer.from(archive).toString("base64");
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
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-ext-exports-data-"));
  const preparedRoot = await mkdtemp(join(tmpdir(), "spirit-ext-exports-src-"));
  const trace: string[] = [];
  (globalThis as Record<string, unknown>)[RUNTIME_TRACE_GLOBAL] = trace;
  const manager = createHostExtensionManager({ spiritDataDir });
  let counter = 0;

  const install = async (spec: ExtensionPackageSpec, replaceExisting = false): Promise<string> => {
    const dir = join(preparedRoot, `${spec.name}-${++counter}`);
    await writePreparedExtensionPackage(dir, spec);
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
    await rm(spiritDataDir, { recursive: true, force: true });
    await rm(preparedRoot, { recursive: true, force: true });
  }
}

test("buildHostExtensionManifestFromDump normalizes manifest.exports and manifest.consumes without extra capabilities", async () => {
  const dump = parseExtensionDump({
    schemaVersion: 1,
    name: "consumer-ext",
    version: "1.0.0",
    sourceId: "personal",
    ...localizedTestPackage("Consumer", "Consumes versioned APIs.", {
      supportedHosts: ["desktop", "cli"],
      exports: {
        "consumer.bridge": { version: "2.1.0" },
      },
      consumes: {
        "automations.engine": "^1.0.0",
        "optional.service": { range: "~2.3.0", optional: true },
        "required.service": { range: ">=1.0.0 <2.0.0" },
      },
    }),
  });

  const manifest = await buildHostExtensionManifestFromDump(dump);
  assert.deepEqual(manifest.exports, {
    "consumer.bridge": { version: "2.1.0" },
  });
  assert.deepEqual(manifest.consumes, {
    "automations.engine": { range: "^1.0.0", optional: false },
    "optional.service": { range: "~2.3.0", optional: true },
    "required.service": { range: ">=1.0.0 <2.0.0", optional: false },
  });
  assert.equal(manifest.requestedCapabilities, undefined);
});

test("buildHostExtensionManifestFromDump rejects self-consumption and invalid api declarations", async () => {
  const baseDump = parseExtensionDump({
    schemaVersion: 1,
    name: "sample-ext",
    version: "1.0.0",
    sourceId: "personal",
    ...localizedTestPackage("Sample", "Sample extension.", {
      supportedHosts: ["desktop"],
    }),
  });

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          exports: { "sample.api": { version: "1.0.0" } },
          consumes: { "sample.api": "^1.0.0" },
        },
      }),
    /cannot both export and consume the same extension API: sample\.api/,
  );

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          exports: { invalid: { version: "1.0.0" } },
        },
      }),
    /dot-namespaced/,
  );

  await assert.rejects(
    () =>
      buildHostExtensionManifestFromDump({
        ...baseDump,
        manifest: {
          ...baseDump.manifest,
          consumes: { "sample.api": "not-a-range" },
        },
      }),
    /valid semver range/,
  );
});

test("topological activation resolves provider exports before consumer activates and exposes version", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    await install({
      name: "provider-a",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
        requestedCapabilities: ["secret-storage"],
        secretSlots: ["dummy"],
        contributes: {
          authorizations: [
            {
              id: "probe",
              displayName: { message: "metadata.displayName" },
              action: "probe",
              secretSlots: ["dummy"],
            },
          ],
        },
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
    await install({
      name: "provider-v1-low",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "acme.store": { version: "1.2.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.store": { id: "v1-low" } } };
      }`,
    });
    await install({
      name: "provider-v1-high-b",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "acme.store": { version: "1.9.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.store": { id: "v1-high-b" } } };
      }`,
    });
    await install({
      name: "provider-v1-high-a",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "acme.store": { version: "1.9.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.store": { id: "v1-high-a" } } };
      }`,
    });
    await install({
      name: "provider-v2-incompatible",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "acme.store": { version: "2.0.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.store": { id: "v2" } } };
      }`,
    });

    const consumerId = await install({
      name: "consumer-picker",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
        requestedCapabilities: ["secret-storage"],
        secretSlots: ["dummy"],
        contributes: {
          authorizations: [
            {
              id: "late",
              displayName: { message: "metadata.displayName" },
              action: "late",
              secretSlots: ["dummy"],
            },
          ],
        },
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
        supportedHosts: ["desktop"],
        exports: { "acme.incompatible": { version: "1.0.0" } },
      },
      mainCode: `export function activate() {
        return { exports: { "acme.incompatible": {} } };
      }`,
    });

    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:consumer-opt:undefined:undefined"]);

    // Enable provider later and resolve on demand.
    await manager.setEnabled(providerId, true);
    const lateResult = await manager.invokeAction({
      extensionId: consumerId,
      actionId: "late",
      host: {},
    });
    assert.deepEqual(lateResult, { ping: "pong", syncPresent: true, version: "1.1.0" });

    // Disabling the lazily bound provider cascades teardown to the consumer first.
    await manager.setEnabled(providerId, false);
    assert.deepEqual(trace, [
      "activate:consumer-opt:undefined:undefined",
      "activate:provider-opt",
      "dispose:consumer-opt",
      "dispose:provider-opt",
    ]);
  });
});

test("optional provider activation failure logs warning and degrades to undefined", async () => {
  await withWorkspace(async ({ spiritDataDir, preparedRoot, trace }) => {
    const errors: unknown[][] = [];
    const manager = createHostExtensionManager({ spiritDataDir });
    const providerDir = join(preparedRoot, "broken-opt-provider");
    await writePreparedExtensionPackage(providerDir, {
      name: "broken-opt-provider",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "acme.flaky": { version: "1.0.0" } },
      },
      mainCode: `export function activate() { throw new Error("provider boom"); }`,
    });
    await manager.installPreparedDirectory({ preparedDirectoryPath: providerDir });

    const consumerDir = join(preparedRoot, "resilient-consumer");
    await writePreparedExtensionPackage(consumerDir, {
      name: "resilient-consumer",
      manifest: {
        supportedHosts: ["desktop"],
        consumes: { "acme.flaky": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("flaky=" + String(context.apis.get("acme.flaky")));
      }`,
    });
    const consumer = await manager.installPreparedDirectory({ preparedDirectoryPath: consumerDir });

    await manager.run({
      id: consumer.id,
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

test("undeclared API lookup throws loudly on get, getVersion, and resolve", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const extId = await install({
      name: "undeclared-reader",
      manifest: {
        supportedHosts: ["desktop"],
        requestedCapabilities: ["secret-storage"],
        secretSlots: ["dummy"],
        contributes: {
          authorizations: [
            {
              id: "try-get",
              displayName: { message: "metadata.displayName" },
              action: "try-get",
              secretSlots: ["dummy"],
            },
            {
              id: "try-version",
              displayName: { message: "metadata.displayName" },
              action: "try-version",
              secretSlots: ["dummy"],
            },
            {
              id: "try-resolve",
              displayName: { message: "metadata.displayName" },
              action: "try-resolve",
              secretSlots: ["dummy"],
            },
          ],
        },
      },
      mainCode: `export function activate() {
        return {
          actions: {
            "try-get": (ctx) => ctx.apis.get("acme.secret"),
            "try-version": (ctx) => ctx.apis.getVersion("acme.secret"),
            "try-resolve": (ctx) => ctx.apis.resolve("acme.secret"),
          },
        };
      }`,
    });

    await assert.rejects(
      () => manager.invokeAction({ extensionId: extId, actionId: "try-get", host: {} }),
      /cannot access undeclared extension API "acme\.secret"/,
    );
    await assert.rejects(
      () => manager.invokeAction({ extensionId: extId, actionId: "try-version", host: {} }),
      /cannot access undeclared extension API "acme\.secret"/,
    );
    await assert.rejects(
      () => manager.invokeAction({ extensionId: extId, actionId: "try-resolve", host: {} }),
      /cannot access undeclared extension API "acme\.secret"/,
    );
  });
});

test("provider omitting declared export from activate() return throws clearly and disposes", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const providerId = await install({
      name: "missing-export-provider",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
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

test("detects direct (A -> B -> A) and transitive (A -> B -> C -> A) dependency cycles", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "cycle-a",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "cycle.a": { version: "1.0.0" } },
        consumes: { "cycle.b": "^1.0.0" },
      },
      mainCode: `export function activate() { return { exports: { "cycle.a": {} } }; }`,
    });
    await install({
      name: "cycle-b",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "cycle.b": { version: "1.0.0" } },
        consumes: { "cycle.a": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate() { return { exports: { "cycle.b": {} } }; }`,
    });

    await assert.rejects(
      () => manager.run({ id: aId, host: {} }),
      /Circular extension dependency detected: personal\/cycle-a -> personal\/cycle-b -> personal\/cycle-a/,
    );
  });

  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "tri-a",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "tri.a": { version: "1.0.0" } },
        consumes: { "tri.b": "^1.0.0" },
      },
      mainCode: `export function activate() { return { exports: { "tri.a": {} } }; }`,
    });
    await install({
      name: "tri-b",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "tri.b": { version: "1.0.0" } },
        consumes: { "tri.c": "^1.0.0" },
      },
      mainCode: `export function activate() { return { exports: { "tri.b": {} } }; }`,
    });
    await install({
      name: "tri-c",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "tri.c": { version: "1.0.0" } },
        consumes: { "tri.a": "^1.0.0" },
      },
      mainCode: `export function activate() { return { exports: { "tri.c": {} } }; }`,
    });

    await assert.rejects(
      () => manager.run({ id: aId, host: {} }),
      /Circular extension dependency detected: personal\/tri-a -> personal\/tri-b -> personal\/tri-c -> personal\/tri-a/,
    );
  });
});

test("cascades reverse-dependency teardown on setEnabled(false), remove(), and deactivateAll()", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const aId = await install({
      name: "chain-a",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "chain.a": { version: "1.0.0" } },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:a");
        return {
          exports: { "chain.a": { tag: "a" } },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a:aborted=" + context.signal.aborted);
          },
        };
      }`,
    });
    await install({
      name: "chain-b",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "chain.b": { version: "1.0.0" } },
        consumes: { "chain.a": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:b");
        return {
          exports: { "chain.b": { tag: "b" } },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:aborted=" + context.signal.aborted);
          },
        };
      }`,
    });
    const cId = await install({
      name: "chain-c",
      manifest: {
        supportedHosts: ["desktop"],
        consumes: { "chain.b": "^1.0.0" },
      },
      mainCode: `export function activate(context) {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:c");
        return {
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:c:aborted=" + context.signal.aborted);
          },
        };
      }`,
    });

    // 1. setEnabled(a, false) tears down C -> B -> A
    await manager.run({ id: cId, host: {} });
    assert.deepEqual(trace, ["activate:a", "activate:b", "activate:c"]);

    trace.length = 0;
    await manager.setEnabled(aId, false);
    assert.deepEqual(trace, [
      "dispose:c:aborted=true",
      "dispose:b:aborted=true",
      "dispose:a:aborted=true",
    ]);

    // 2. Re-enable A, re-activate C, then deactivateAll() tears down C -> B -> A
    trace.length = 0;
    await manager.setEnabled(aId, true);
    await manager.run({ id: cId, host: {} });
    trace.length = 0;
    await manager.deactivateAll();
    assert.deepEqual(trace, [
      "dispose:c:aborted=true",
      "dispose:b:aborted=true",
      "dispose:a:aborted=true",
    ]);

    // 3. Re-activate C, then remove(a) tears down C -> B -> A
    await manager.run({ id: cId, host: {} });
    trace.length = 0;
    await manager.remove(aId);
    assert.deepEqual(trace, [
      "dispose:c:aborted=true",
      "dispose:b:aborted=true",
      "dispose:a:aborted=true",
    ]);
  });
});

test("hot-reload via importArchive and replaceExisting cascades teardown to active dependents immediately", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const providerV1: ExtensionPackageSpec = {
      name: "hot-provider",
      version: "1.0.0",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "hot.api": { version: "1.0.0" } },
      },
      mainCode: `export function activate() {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider@1.0.0");
        return {
          exports: { "hot.api": { value: () => "v1" } },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:provider@1.0.0");
          },
        };
      }`,
    };
    await manager.importArchive({
      archiveBase64: buildExtensionArchiveBase64(providerV1),
      fileName: "hot-provider-1.0.0.zip",
    });

    const consumerId = await install({
      name: "hot-consumer",
      manifest: {
        supportedHosts: ["desktop"],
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

    // Hot-reload provider via importArchive -> consumer & old provider both tear down immediately!
    trace.length = 0;
    const providerV2: ExtensionPackageSpec = {
      name: "hot-provider",
      version: "1.2.0",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "hot.api": { version: "1.2.0" } },
      },
      mainCode: `export function activate() {
        globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider@1.2.0");
        return {
          exports: { "hot.api": { value: () => "v2" } },
          dispose() {
            globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:provider@1.2.0");
          },
        };
      }`,
    };
    await manager.importArchive({
      archiveBase64: buildExtensionArchiveBase64(providerV2),
      fileName: "hot-provider-1.2.0.zip",
    });
    assert.deepEqual(trace, ["dispose:consumer", "dispose:provider@1.0.0"]);

    // Re-activating consumer binds the updated v2 export cleanly.
    trace.length = 0;
    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider@1.2.0", "activate:consumer:v2:1.2.0"]);

    // Hot-reload via installPreparedDirectory(replaceExisting: true) also cascades immediately.
    trace.length = 0;
    await install(
      {
        name: "hot-provider",
        version: "1.3.0",
        manifest: {
          supportedHosts: ["desktop"],
          exports: { "hot.api": { version: "1.3.0" } },
        },
        mainCode: `export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:provider@1.3.0");
          return { exports: { "hot.api": { value: () => "v3" } } };
        }`,
      },
      true,
    );
    assert.deepEqual(trace, ["dispose:consumer", "dispose:provider@1.2.0"]);

    trace.length = 0;
    await manager.run({ id: consumerId, host: {} });
    assert.deepEqual(trace, ["activate:provider@1.3.0", "activate:consumer:v3:1.3.0"]);
  });
});

test("diamond dependency graph tears down in strict reverse topological order", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const aId = await install({
      name: "diamond-a",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "diamond.a": { version: "1.0.0" } },
      },
      mainCode: `export function activate() {
        return {
          exports: { "diamond.a": {} },
          dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a"); },
        };
      }`,
    });
    await install({
      name: "diamond-b",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "diamond.b": { version: "1.0.0" } },
        consumes: { "diamond.a": "^1.0.0" },
      },
      mainCode: `export function activate() {
        return {
          exports: { "diamond.b": {} },
          dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b"); },
        };
      }`,
    });
    await install({
      name: "diamond-c",
      manifest: {
        supportedHosts: ["desktop"],
        exports: { "diamond.c": { version: "1.0.0" } },
        consumes: { "diamond.a": "^1.0.0" },
      },
      mainCode: `export function activate() {
        return {
          exports: { "diamond.c": {} },
          dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:c"); },
        };
      }`,
    });
    const dId = await install({
      name: "diamond-d",
      manifest: {
        supportedHosts: ["desktop"],
        consumes: { "diamond.b": "^1.0.0", "diamond.c": "^1.0.0" },
      },
      mainCode: `export function activate() {
        return {
          dispose() { globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:d"); },
        };
      }`,
    });

    await manager.run({ id: dId, host: {} });
    await manager.setEnabled(aId, false);
    assert.equal(trace[0], "dispose:d");
    assert.equal(trace[trace.length - 1], "dispose:a");
    assert.deepEqual([...trace].sort(), ["dispose:a", "dispose:b", "dispose:c", "dispose:d"]);
  });
});

test("detects cycles triggered dynamically via context.apis.resolve() during activate()", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "dyn-a",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
        exports: { "dyn.b": { version: "1.0.0" } },
        consumes: { "dyn.a": { range: "^1.0.0", optional: true } },
      },
      mainCode: `export function activate() {
        return { exports: { "dyn.b": {} } };
      }`,
    });
    // Start with b disabled so a's pre-activation resolution skips b,
    // then a enables b inside activate() and calls context.apis.resolve("dyn.b").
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
    let releaseDependentDispose!: () => void;
    let dependentDisposeStarted!: () => void;
    const dependentDisposeStartedPromise = new Promise<void>((resolve) => {
      dependentDisposeStarted = resolve;
    });
    const dependentDisposeGate = new Promise<void>((resolve) => {
      releaseDependentDispose = resolve;
    });
    const hookKey = "__spiritConcurrentTeardownHooks";
    (globalThis as Record<string, unknown>)[hookKey] = {
      dependentDisposeStarted,
      dependentDisposeGate,
    };

    try {
      const aId = await install({
        name: "conc-a",
        manifest: {
          supportedHosts: ["desktop"],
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
          supportedHosts: ["desktop"],
          consumes: { "conc.a": "^1.0.0" },
        },
        mainCode: `export function activate() {
          return {
            async dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:start");
              globalThis.${hookKey}.dependentDisposeStarted();
              await globalThis.${hookKey}.dependentDisposeGate;
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b:end");
              throw new Error("dependent B dispose boom");
            },
          };
        }`,
      });
      const cId = await install({
        name: "conc-c",
        manifest: {
          supportedHosts: ["desktop"],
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

      await manager.run({ id: bId, host: {} });

      // Start first teardown; wait until B is mid-dispose().
      const teardown1 = manager.deactivate(aId);
      await dependentDisposeStartedPromise;

      // Launch a concurrent teardown of A and a concurrent late-binding activation of C.
      const teardown2 = manager.deactivate(aId);
      const lateConsumer = manager.run({ id: cId, host: {} });

      // Wait briefly so C's async manifest listing finishes and C actually collides with
      // deactivating A while B.dispose() is still blocked on dependentDisposeGate.
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.deepEqual(trace, ["dispose:b:start"]);

      releaseDependentDispose();

      const [res1, res2, lateRes] = await Promise.allSettled([teardown1, teardown2, lateConsumer]);
      assert.equal(res1.status, "rejected");
      assert.match(String(res1.reason), /dependent B dispose boom/);
      assert.equal(res2.status, "rejected");
      assert.match(String(res2.reason), /dependent B dispose boom/);
      // Late consumer attempting to bind to deactivating A must be rejected (not orphaned).
      assert.equal(lateRes.status, "rejected");
      // Reverse topological order preserved strictly: B finished before A started.
      assert.deepEqual(trace, ["dispose:b:start", "dispose:b:end", "dispose:a"]);
    } finally {
      delete (globalThis as Record<string, unknown>)[hookKey];
    }
  });
});

test("concurrent stale-version reload awaits old dispose, activates replacement once, and tracks all dependents", async () => {
  await withWorkspace(async ({ spiritDataDir, preparedRoot, manager, trace, install }) => {
    let releaseOldDispose!: () => void;
    const oldDisposeGate = new Promise<void>((resolve) => {
      releaseOldDispose = resolve;
    });
    let oldDisposeStarted!: () => void;
    const oldDisposeStartedPromise = new Promise<void>((resolve) => {
      oldDisposeStarted = resolve;
    });
    const hookKey = "__spiritStaleReloadHooks";
    (globalThis as Record<string, unknown>)[hookKey] = {
      oldDisposeStarted,
      oldDisposeGate,
    };

    try {
      const aId = await install({
        name: "stale-a",
        version: "1.0.0",
        manifest: {
          supportedHosts: ["desktop"],
          exports: { "stale.api": { version: "1.0.0" } },
        },
        mainCode: `export function activate() {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:a@1.0.0");
          return {
            exports: { "stale.api": { ver: "v1" } },
            async dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a@1.0.0:start");
              globalThis.${hookKey}.oldDisposeStarted();
              await globalThis.${hookKey}.oldDisposeGate;
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:a@1.0.0:end");
            },
          };
        }`,
      });
      await manager.run({ id: aId, host: {} });

      const bId = await install({
        name: "stale-b",
        manifest: {
          supportedHosts: ["desktop"],
          consumes: { "stale.api": "^1.0.0" },
        },
        mainCode: `export function activate(context) {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:b:" + context.apis.get("stale.api").ver);
          return {
            dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:b");
            },
          };
        }`,
      });
      const cId = await install({
        name: "stale-c",
        manifest: {
          supportedHosts: ["desktop"],
          consumes: { "stale.api": "^1.0.0" },
        },
        mainCode: `export function activate(context) {
          globalThis.${RUNTIME_TRACE_GLOBAL}.push("activate:c:" + context.apis.get("stale.api").ver);
          return {
            dispose() {
              globalThis.${RUNTIME_TRACE_GLOBAL}.push("dispose:c");
            },
          };
        }`,
      });

      // Replace A on disk bypassing manager.installPreparedDirectory (simulating external update)
      // so the live cache holds stale A@1.0.0 when B and C activate concurrently.
      const v2Dir = join(preparedRoot, "stale-a-v2");
      await writePreparedExtensionPackage(v2Dir, {
        name: "stale-a",
        version: "1.1.0",
        manifest: {
          supportedHosts: ["desktop"],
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
      await oldDisposeStartedPromise;
      await Promise.resolve();
      // Replacement must not start activating while old dispose is still running.
      assert.deepEqual(trace, ["dispose:a@1.0.0:start"]);
      releaseOldDispose();
      await runBoth;

      // A@1.1.0 activated strictly AFTER A@1.0.0 finished disposing, and EXACTLY ONCE.
      assert.equal(trace.filter((line) => line === "activate:a@1.1.0").length, 1);
      assert.ok(trace.indexOf("dispose:a@1.0.0:end") < trace.indexOf("activate:a@1.1.0"));
      assert.ok(trace.includes("activate:b:v2"));
      assert.ok(trace.includes("activate:c:v2"));

      // Disabling A cascades to BOTH B and C (neither was orphaned by cache overwrite).
      trace.length = 0;
      await manager.setEnabled(aId, false);
      assert.equal(trace[trace.length - 1], "dispose:a@1.1.0");
      assert.deepEqual([...trace].sort(), ["dispose:a@1.1.0", "dispose:b", "dispose:c"]);
    } finally {
      delete (globalThis as Record<string, unknown>)[hookKey];
    }
  });
});

test("dependent dispose() can still read apis.get() and apis.getVersion() while apis.resolve() rejects with abort", async () => {
  await withWorkspace(async ({ manager, trace, install }) => {
    const aId = await install({
      name: "cleanup-a",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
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

test("detects transitive cycle through already-settled provider callback via AsyncLocalStorage", async () => {
  await withWorkspace(async ({ manager, install }) => {
    const aId = await install({
      name: "als-a",
      manifest: {
        supportedHosts: ["desktop"],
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
        supportedHosts: ["desktop"],
        exports: { "als.b": { version: "1.0.0" } },
        consumes: { "als.a": "^1.0.0" },
      },
      mainCode: `export async function activate(context) {
        const a = context.apis.get("als.a");
        await a.callBackIntoB();
        return { exports: { "als.b": {} } };
      }`,
    });

    // Activate and settle A while B is still disabled, then enable B and activate B.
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
        supportedHosts: ["desktop"],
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
