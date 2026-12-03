import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import {
  loadConfig,
  setSpiritDataDirOverride,
  type DesktopConfigFile,
} from "@spiritagent/sessions/host/storage";

import { DesktopHostService } from "./service.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("DesktopHostService provider sync, profile cache, timeouts, and completion (#10.1, #10.5, #10.6, #10.7)", () => {
  it("reloads state.config, refreshes runtime/presence, and emits snapshot after mutating provider.* RPCs (#10.1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-provider-sync-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const initialConfig = await loadConfig();
    const service = new DesktopHostService();
    const internal = service as unknown as {
      state: { workspaceRoot: string; workspaceBinding: "project"; config: DesktopConfigFile };
      callDaemonProviderRpc: (method: string, params?: unknown) => Promise<unknown>;
      refreshModelKeyPresence: () => Promise<void>;
      refreshRuntime: (options?: { refreshDaemonConfig?: boolean }) => Promise<void>;
      emitLiveSnapshotUpdate: () => void;
      clearActiveBundleContextUsage: () => void;
      activeBundle: () => { activeModel?: unknown; deferredRuntimeRefreshWhileBusy: boolean };
    };

    const activeBundle = { deferredRuntimeRefreshWhileBusy: false };
    internal.state = {
      workspaceRoot: dir,
      workspaceBinding: "project",
      config: initialConfig,
    };
    internal.activeBundle = () => activeBundle;
    internal.clearActiveBundleContextUsage = () => {};

    const presenceSpy = vi.fn(async () => {});
    const runtimeSpy = vi.fn(async () => {});
    const emitSpy = vi.fn();
    internal.refreshModelKeyPresence = presenceSpy;
    internal.refreshRuntime = runtimeSpy;
    internal.emitLiveSnapshotUpdate = emitSpy;

    internal.callDaemonProviderRpc = async (method: string) => {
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
                models: [{ name: "studio-pro" }],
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
            models: [{ name: "studio-pro" }],
          },
          activeModel: { providerId: "studio", name: "studio-pro" },
        };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    };

    await service.providerConnect({
      extensionId: "built-in/custom",
      providerId: "custom",
      models: [{ name: "studio-pro" }],
      setActiveModel: true,
    });

    assert.equal(internal.state.config.providers.length, 1);
    assert.equal(internal.state.config.providers[0]?.id, "studio");
    assert.deepEqual(internal.state.config.activeModel, {
      providerId: "studio",
      name: "studio-pro",
    });
    assert.equal(presenceSpy.mock.calls.length, 1);
    assert.equal(runtimeSpy.mock.calls.length, 1);
    assert.equal(emitSpy.mock.calls.length, 1);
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
        models: [{ name: "shared-model" }],
      },
      {
        id: "provider-b",
        extensionId: "built-in/custom",
        provider: "custom",
        config: {},
        models: [{ name: "shared-model" }],
      },
    ];
    config.activeModel = { providerId: "provider-b", name: "shared-model" };

    const service = new DesktopHostService();
    const internal = service as unknown as {
      state: { workspaceRoot: string; workspaceBinding: "project"; config: DesktopConfigFile };
      callDaemonProviderRpc: (method: string, params?: unknown) => Promise<unknown>;
      emitLiveSnapshotUpdate: () => void;
      applyContextUsageCatalogRefresh: (input: {
        bundle: { id: string; contextUsage?: { contextLength: number; percent: number } };
        usage: { inputTokens: number };
        activeModel: { providerId?: string; name: string; apiBase: string };
      }) => Promise<void>;
    };
    internal.state = { workspaceRoot: dir, workspaceBinding: "project", config };
    internal.emitLiveSnapshotUpdate = () => {};

    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    internal.callDaemonProviderRpc = async (method, params) => {
      rpcCalls.push({ method, params });
      if (method === "provider.models.list") {
        return {
          instanceId: "provider-b",
          models: [
            {
              name: "shared-model",
              selection: { name: "shared-model" },
              profile: { name: "shared-model", contextLength: 200_000 },
              profileSource: "catalog",
              delisted: false,
            },
          ],
          catalogModels: [],
        };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    };

    const bundle: { id: string; contextUsage?: { contextLength: number; percent: number } } = {
      id: "b1",
    };
    await internal.applyContextUsageCatalogRefresh({
      bundle,
      usage: { inputTokens: 50_000 },
      activeModel: { providerId: "provider-b", name: "shared-model", apiBase: "" },
    });
    await internal.applyContextUsageCatalogRefresh({
      bundle,
      usage: { inputTokens: 60_000 },
      activeModel: { providerId: "provider-b", name: "shared-model", apiBase: "" },
    });

    // Must call non-forced provider.models.list ONCE for provider-b (never provider.models.refresh!)
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0]?.method, "provider.models.list");
    assert.deepEqual(rpcCalls[0]?.params, { instanceId: "provider-b" });
    assert.equal(bundle.contextUsage?.contextLength, 200_000);
  });

  it("forwards recent edits from journal and aborts in-flight code completion via RPC (#10.7)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-completion-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    config.agents.codeCompletion.enabled = true;

    const service = new DesktopHostService();
    const internal = service as unknown as {
      state: { workspaceRoot: string; workspaceBinding: "project"; config: DesktopConfigFile };
      callDaemonProviderRpc: (method: string, params?: unknown) => Promise<unknown>;
    };
    internal.state = { workspaceRoot: dir, workspaceBinding: "project", config };

    await service.recordCodeCompletionFileState({
      relativePath: "src/main.ts",
      baselineText: "const a = 1;\n",
      currentText: "const a = 2;\n",
    });

    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let releaseRequest!: (val: unknown) => void;
    internal.callDaemonProviderRpc = async (method, params) => {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (method === "provider.codeCompletion.request") {
        return new Promise((resolve) => {
          releaseRequest = resolve;
        });
      }
      return { aborted: true };
    };

    const reqPromise = service.requestCodeCompletion({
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

    await service.abortCodeCompletion();
    const abortCall = rpcCalls.find((call) => call.method === "provider.codeCompletion.abort");
    assert.ok(abortCall);
    assert.equal(abortCall.params["requestId"], reqCall.params["requestId"]);

    releaseRequest({ operations: [{ kind: "insert", line: 1, column: 13, text: ";" }] });
    assert.deepEqual(await reqPromise, { operations: [] });
  });

  it("enforces timeout on non-interactive enqueueExtensionHostRequest (#10.6)", async () => {
    const service = new DesktopHostService();
    const internal = service as unknown as {
      emitLiveSnapshotUpdate: () => void;
      pendingExtensionHostRequests: unknown[];
      enqueueExtensionHostRequest: (
        request: { kind: "openExternal"; url: string },
        options?: { timeoutMs?: number },
      ) => Promise<unknown>;
    };
    internal.emitLiveSnapshotUpdate = () => {};

    await assert.rejects(
      () =>
        internal.enqueueExtensionHostRequest(
          { kind: "openExternal", url: "https://example.test/" },
          { timeoutMs: 25 },
        ),
      /timed out/,
    );
    assert.equal(internal.pendingExtensionHostRequests.length, 0);
  });
});
