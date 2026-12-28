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
      requestThrottledLiveSnapshotEmit: () => {},
    },
  } as unknown as WorkbenchServiceContext;

  return { ctx, state, activeBundle };
}

describe("DesktopHostService provider sync, profile cache, and timeouts", () => {
  it("reloads state.config, refreshes runtime, and emits snapshot after mutating provider.* RPCs", async () => {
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

  it("caches profiles from providerModelsList instead of forced refresh and looks up by activeModel.providerId", async () => {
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

      assert.equal(rpcCalls.length, 1);
      assert.equal(rpcCalls[0]?.method, "provider.models.list");
      assert.deepEqual(rpcCalls[0]?.params, { instanceId: "provider-b" });
      assert.equal(activeBundle.contextUsage?.contextLength, 200_000);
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
    const requestEmit = vi.fn();
    ctx.runtime.requestThrottledLiveSnapshotEmit = requestEmit;
    let capabilities = ["languageModel"];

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
                contribution: { capabilities: ["chat"] },
                configErrors: [],
                models: [
                  {
                    name: "catalog-model",
                    inCatalog: true,
                    isManual: false,
                    profile: {
                      name: "catalog-model",
                      capabilities,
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
      assert.equal(controller.isModelReadyForSnapshot(config.activeModel), false);
      await vi.waitFor(() => assert.equal(requestEmit.mock.calls.length, 1));
      assert.equal(controller.isModelReadyForSnapshot(config.activeModel), true);
      await (controller as any).handleCatalogChangedNotification();
      assert.equal(readyFlag, true);
      assert.equal(controller.providerRevision(), 1);
      assert.equal(emitSpy.mock.calls.length, 1);
      assert.equal(
        controller.resolveCachedContextLength({ providerId: "studio", name: "catalog-model" }),
        128_000,
      );
      capabilities = [];
      await (controller as any).handleCatalogChangedNotification();
      assert.equal(readyFlag, false);
      assert.equal(controller.isModelReadyForSnapshot(config.activeModel), false);
    } finally {
      controller.shutdown();
    }
  });

  it("caches and coalesces providerListInstances by locale, overlays updated activeModel, and invalidates on mutations", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-provider-cache-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    config.activeModel = { providerId: "studio", name: "model-a" };
    const { ctx, state } = createProviderTestContext({
      workspaceRoot: dir,
      config,
    });

    const controller = new ProvidersConfigController(ctx);
    try {
      let rpcCalls = 0;
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      vi.spyOn(controller, "callDaemonProviderRpc").mockImplementation(async (method) => {
        if (method === "provider.listInstances") {
          rpcCalls += 1;
          if (rpcCalls === 1) {
            await firstGate;
          }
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
                models: [{ name: "model-a", inCatalog: true, isManual: false }],
              },
            ],
            activeModel: { providerId: "studio", name: "model-a" },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      });

      const p1 = controller.providerListInstances();
      const p2 = controller.providerListInstances();
      assert.equal(rpcCalls, 1);
      releaseFirst();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1.instances.length, 1);
      assert.equal(r2.instances.length, 1);

      // Subsequent lookup hits cache and reflects updated activeModel from state.config.
      state.config.activeModel = { providerId: "studio", name: "model-b" };
      const cached = await controller.providerListInstances();
      assert.equal(rpcCalls, 1);
      assert.deepEqual(cached.activeModel, { providerId: "studio", name: "model-b" });

      // Empty activeModel in state.config must be omitted (not injected as { providerId: "", name: "" }).
      state.config.activeModel = { providerId: "", name: "" };
      const cachedEmpty = await controller.providerListInstances();
      assert.equal(rpcCalls, 1);
      assert.equal(cachedEmpty.activeModel, undefined);

      // Explicit locale uses separate cache entry and forwards locale to RPC.
      await controller.providerListInstances({ locale: "ja-JP" });
      assert.equal(rpcCalls, 2);

      // Invalidation forces fresh RPC on next call.
      controller.invalidateProviderInstancesCache();
      await controller.providerListInstances();
      assert.equal(rpcCalls, 3);

      // provider.changed invalidates cache eagerly even when host state is not initialized.
      ctx.state = () => undefined;
      (
        controller as unknown as { handleProviderChangedNotification(params: unknown): void }
      ).handleProviderChangedNotification({ reason: "config", instanceId: "studio" });
      await controller.providerListInstances();
      assert.equal(rpcCalls, 4);
    } finally {
      controller.shutdown();
    }
  });

  it("enforces timeout on non-interactive enqueueExtensionHostRequest", async () => {
    const ctx = {
      runtime: {
        emitLiveSnapshotUpdate: () => {},
      },
    } as unknown as WorkbenchServiceContext;
    const controller = new ExtensionUiTabsController(ctx, {
      resolveExtensionUiAsset: async () => null,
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
