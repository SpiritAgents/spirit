import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  loadConfig,
  setSpiritDataDirOverride,
  type DesktopConfigFile,
} from "@spiritagent/sessions/host/storage";

import { ExtensionUiTabsController } from "./service/extension-ui-tabs-controller.js";
import { ProvidersConfigController } from "./service/providers-config-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service/service-context.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

function createProviderTestContext(input: {
  workspaceRoot: string;
  config: DesktopConfigFile;
  activeBundle?: Partial<SessionBundle>;
  refreshRuntime?: (options?: { refreshDaemonConfig?: boolean }) => Promise<void>;
  emitLiveSnapshotUpdate?: () => void;
}) {
  const state = {
    workspaceRoot: input.workspaceRoot,
    workspaceBinding: "project" as const,
    config: input.config,
  } as HostState;
  const activeBundle = {
    id: "b1",
    deferredRuntimeRefreshWhileBusy: undefined,
    ...input.activeBundle,
  } as SessionBundle;

  const ctx = {
    sessionRegistry: {
      getActive: () => activeBundle,
      activeSessionId: () => activeBundle.id,
    },
    state: () => state,
    requireState: () => state,
    activeBundle: () => activeBundle,
    isActiveRuntimeBusy: () => false,
    setActiveApiKeyConfigured: () => {},
    runSerialized: async <T>(work: () => Promise<T>) => work(),
    runtime: {
      refreshRuntime: input.refreshRuntime ?? (async () => {}),
      refreshActiveModelTransportConfig: async () => {},
      emitLiveSnapshotUpdate: input.emitLiveSnapshotUpdate ?? (() => {}),
    },
  } as unknown as WorkbenchServiceContext;

  return { ctx, state, activeBundle };
}

describe("DesktopHostService provider sync, profile cache, timeouts, and completion (#10.1, #10.5, #10.6, #10.7)", () => {
  it("reloads state.config, refreshes runtime, and emits snapshot after mutating provider.* RPCs (#10.1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-provider-sync-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const initialConfig = await loadConfig();
    const runtimeSpy = vi.fn(async () => {});
    const emitSpy = vi.fn();
    const { ctx, state } = createProviderTestContext({
      workspaceRoot: dir,
      config: initialConfig,
      refreshRuntime: runtimeSpy,
      emitLiveSnapshotUpdate: emitSpy,
    });

    const controller = new ProvidersConfigController(ctx);
    try {
      vi.spyOn(controller, "callDaemonProviderRpc").mockImplementation(async (method: string) => {
        if (method === "provider.connect") {
          await writeFile(
            path.join(dir, "config.json"),
            JSON.stringify({
              schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
              providers: [
                {
                  id: "studio",
                  extensionId: "built-in/custom",
                  provider: "custom",
                  config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
                  manualModels: [{ name: "studio-pro" }],
                },
              ],
              activeModel: { providerId: "studio", name: "studio-pro" },
            }),
          );
          return {
            instance: {
              id: "studio",
              extensionId: "built-in/custom",
              provider: "custom",
              config: {},
              manualModels: [{ name: "studio-pro" }],
            },
            activeModel: { providerId: "studio", name: "studio-pro" },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      });

      assert.equal(controller.providerRevision(), 0);
      await controller.providerConnect({
        extensionId: "built-in/custom",
        providerId: "custom",
        manualModels: [{ name: "studio-pro" }],
        setActiveModel: true,
      });

      assert.equal(state.config.providers.length, 1);
      assert.equal(state.config.providers[0]?.id, "studio");
      assert.deepEqual(state.config.activeModel, {
        providerId: "studio",
        name: "studio-pro",
      });
      assert.equal(controller.providerRevision(), 1);
      assert.equal(runtimeSpy.mock.calls.length, 1);
      assert.equal(emitSpy.mock.calls.length, 1);
    } finally {
      controller.shutdown();
    }
  });

  it("caches profiles from providerModelsList instead of forced refresh and looks up by activeModel.providerId (#10.5)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-context-cache-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    config.providers = [
      {
        id: "provider-a",
        extensionId: "built-in/custom",
        provider: "custom",
        config: {},
        manualModels: [{ name: "shared-model" }],
      },
      {
        id: "provider-b",
        extensionId: "built-in/custom",
        provider: "custom",
        config: {},
        manualModels: [{ name: "shared-model" }],
      },
    ];
    config.activeModel = { providerId: "provider-b", name: "shared-model" };

    const { ctx, activeBundle } = createProviderTestContext({
      workspaceRoot: dir,
      config,
    });
    const controller = new ProvidersConfigController(ctx);
    try {
      const rpcCalls: Array<{ method: string; params: unknown }> = [];
      vi.spyOn(controller, "callDaemonProviderRpc").mockImplementation(async (method, params) => {
        rpcCalls.push({ method, params });
        if (method === "provider.models.list") {
          return {
            instanceId: "provider-b",
            models: [
              {
                name: "shared-model",
                inCatalog: true,
                isManual: false,
                profile: {
                  name: "shared-model",
                  capabilities: ["languageModel"],
                  contextLength: 200_000,
                },
                profileSource: "catalog",
              },
            ],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      });

      await controller.applyContextUsageCatalogRefresh({
        bundle: activeBundle,
        usage: { inputTokens: 50_000 },
        activeModel: { providerId: "provider-b", name: "shared-model" },
      });
      await controller.applyContextUsageCatalogRefresh({
        bundle: activeBundle,
        usage: { inputTokens: 60_000 },
        activeModel: { providerId: "provider-b", name: "shared-model" },
      });

      // Must call non-forced provider.models.list ONCE for provider-b (never provider.models.refresh!)
      assert.equal(rpcCalls.length, 1);
      assert.equal(rpcCalls[0]?.method, "provider.models.list");
      assert.deepEqual(rpcCalls[0]?.params, { instanceId: "provider-b" });
      assert.equal(activeBundle.contextUsage?.contextLength, 200_000);
    } finally {
      controller.shutdown();
    }
  });

  it("forwards recent edits from journal and aborts in-flight code completion via RPC (#10.7)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-completion-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    config.agents.codeCompletion.enabled = true;

    const { ctx } = createProviderTestContext({ workspaceRoot: dir, config });
    const controller = new ProvidersConfigController(ctx);
    try {
      await controller.recordCodeCompletionFileState({
        relativePath: "src/main.ts",
        baselineText: "const a = 1;\n",
        currentText: "const a = 2;\n",
      });

      const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
      let releaseRequest!: (val: unknown) => void;
      vi.spyOn(controller, "callDaemonProviderRpc").mockImplementation(async (method, params) => {
        rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
        if (method === "provider.codeCompletion.request") {
          return new Promise((resolve) => {
            releaseRequest = resolve;
          });
        }
        return { aborted: true };
      });

      const reqPromise = controller.requestCodeCompletion({
        relativePath: "src/main.ts",
        languageId: "typescript",
        documentText: "const a = 2;\n",
        cursorLine: 1,
        cursorColumn: 13,
      });

      const reqCall = rpcCalls.find((call) => call.method === "provider.codeCompletion.request");
      assert.ok(reqCall);
      assert.match(String(reqCall.params["recentEditsText"] ?? ""), /const a = 2/);
      assert.equal(typeof reqCall.params["requestId"], "string");

      await controller.abortCodeCompletion();
      const abortCall = rpcCalls.find((call) => call.method === "provider.codeCompletion.abort");
      assert.ok(abortCall);
      assert.equal(abortCall.params["requestId"], reqCall.params["requestId"]);

      releaseRequest({ operations: [{ kind: "insert", line: 1, column: 13, text: ";" }] });
      assert.deepEqual(await reqPromise, { operations: [] });
    } finally {
      controller.shutdown();
    }
  });

  it("handles Daemon provider.changed catalog notifications by invalidating cache, updating readiness, bumping providerRevision, and emitting live snapshot", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-provider-changed-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    config.providers = [
      {
        id: "studio",
        extensionId: "built-in/custom",
        provider: "custom",
        config: {},
      },
    ];
    config.activeModel = { providerId: "studio", name: "catalog-model" };

    let readyFlag: boolean | undefined;
    const emitSpy = vi.fn();
    const { ctx } = createProviderTestContext({
      workspaceRoot: dir,
      config,
      emitLiveSnapshotUpdate: emitSpy,
    });
    ctx.setActiveApiKeyConfigured = (configured: boolean) => {
      readyFlag = configured;
    };

    const controller = new ProvidersConfigController(ctx);
    try {
      vi.spyOn(controller, "callDaemonProviderRpc").mockImplementation(async (method) => {
        if (method === "provider.listInstances") {
          return {
            instances: [
              {
                id: "studio",
                extensionId: "built-in/custom",
                provider: "custom",
                enabled: true,
                status: "ready",
                credentialsConfigured: true,
                configErrors: [],
                models: [
                  {
                    name: "catalog-model",
                    inCatalog: true,
                    isManual: false,
                    profile: {
                      name: "catalog-model",
                      capabilities: ["languageModel"],
                      contextLength: 128_000,
                    },
                    profileSource: "catalog",
                  },
                ],
              },
            ],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      });

      assert.equal(controller.providerRevision(), 0);
      await (controller as any).handleCatalogChangedNotification();
      assert.equal(readyFlag, true);
      assert.equal(controller.providerRevision(), 1);
      assert.equal(emitSpy.mock.calls.length, 1);
      assert.equal(
        controller.resolveCachedContextLength({ providerId: "studio", name: "catalog-model" }),
        128_000,
      );
    } finally {
      controller.shutdown();
    }
  });

  it("enforces timeout on non-interactive enqueueExtensionHostRequest (#10.6)", async () => {
    const ctx = {
      runtime: {
        emitLiveSnapshotUpdate: () => {},
      },
    } as unknown as WorkbenchServiceContext;
    const controller = new ExtensionUiTabsController(ctx, {
      resolveExtensionViewFile: async () => null,
      enableWebExtensionHostCapabilities: () => {},
    });

    await assert.rejects(
      () =>
        controller.enqueueExtensionHostRequest(
          { kind: "openExternal", url: "https://example.test/" },
          { timeoutMs: 25 },
        ),
      /timed out/,
    );
    assert.equal(controller.pendingExtensionHostRequests().length, 0);
  });
});
