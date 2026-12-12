import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import type {
  DesktopSnapshot,
  ProviderModelIntentPatch,
  UpdateConfigRequest,
} from "@spiritagent/api/types";
import { SPIRIT_CONFIG_SCHEMA_VERSION, type ProviderEntry } from "@spiritagent/config";
import { updateConfigCommand, type HostModelCommandContext } from "./host-model-commands.js";
import {
  loadConfig,
  runWithSpiritDataDir,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "./storage.js";

const mockSetKeyringPassword = vi.fn();

vi.mock("@spiritagent/config/keyring-secret", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spiritagent/config/keyring-secret")>();
  return {
    ...actual,
    setKeyringPassword: (...args: unknown[]) => mockSetKeyringPassword(...args),
  };
});

describe("updateConfigCommand (general settings)", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    mockSetKeyringPassword.mockReset();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("updates general settings without apiBase or apiKey, never writes keyring credentials, and emits field-level model patches", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-host-model-cmd-"));
    tempDirs.push(dataDir);

    const initialProviders: ProviderEntry[] = [
      {
        id: "demo",
        extensionId: "test/demo",
        provider: "demo",
        enabled: true,
        config: { baseUrl: "https://gateway.example.invalid/v1" },
        models: [
          {
            name: "demo-pro",
            serviceTier: "priority",
            profile: {
              contextLength: 128_000,
              effort: { values: ["low", "medium", "high"], default: "medium" },
            },
          },
        ],
      },
    ];

    const configPath = path.join(dataDir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify(
        {
          schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
          providers: initialProviders,
          activeModel: { providerId: "demo", name: "demo-pro" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const modelPatchCalls: Array<{
      instanceId: string;
      modelName: string;
      patch: ProviderModelIntentPatch;
    }> = [];

    await runWithSpiritDataDir(dataDir, async () => {
      const config: DesktopConfigFile = await loadConfig();
      const state = {
        workspaceRoot: dataDir,
        workspaceBinding: "project" as const,
        config,
        metadata: {} as HostMetadataSummary,
      };
      const bundle = {
        deferredRuntimeRefreshWhileBusy: undefined,
        activeModel: config.activeModel,
      };
      const ctx: HostModelCommandContext = {
        runSerialized: (work) => work(),
        ensureInitialized: async () => {},
        requireState: () => state,
        activeBundle: () => bundle,
        isRuntimeBusy: () => false,
        refreshRuntime: async () => {},
        refreshActiveModelTransportConfig: async () => {},
        flushDeferredRuntimeRefreshIfIdle: async () => {},
        persistCurrentSessionIfNeeded: async () => {},
        clearActiveContextUsage: () => {},
        setLastRuntimeError: () => {},
        buildSnapshot: () => ({}) as DesktopSnapshot,
        disposeAllLspServices: async () => {},
        invalidateToolExecutors: () => {},
        applyWebToolExposureToRuntimes: async () => {},
        refreshLspSnapshot: async () => {},
        updateProviderModel: async (instanceId, modelName, patch) => {
          modelPatchCalls.push({ instanceId, modelName, patch });
          const profile = initialProviders[0]?.models[0]?.profile;
          return {
            name: modelName,
            serviceTier: "priority",
            mode: "deep",
            ...(patch.effort && patch.effort !== null ? { effort: patch.effort } : {}),
            ...(profile ? { profile } : {}),
          };
        },
      };

      // Even if a legacy client sneaks apiBase/apiKey onto the raw request, general settings must ignore them
      const request = {
        activeModel: { providerId: "demo", name: "demo-pro" },
        uiLocale: "ja",
        effort: "high",
        apiBase: "https://legacy.example.invalid/v1",
        apiKey: "sk-must-never-be-written",
      } as unknown as UpdateConfigRequest;

      await updateConfigCommand(ctx, request);

      assert.equal(mockSetKeyringPassword.mock.calls.length, 0);
      assert.deepEqual(modelPatchCalls, [
        {
          instanceId: "demo",
          modelName: "demo-pro",
          patch: { effort: "high" },
        },
      ]);

      const persisted = JSON.parse(await readFile(configPath, "utf8")) as {
        uiLocale?: string;
        providers: unknown[];
      };
      assert.equal(persisted.uiLocale, "ja");
      assert.deepEqual(persisted.providers, initialProviders);
      // In-memory model adopts concurrent edits merged by the daemon (e.g. mode: "deep")
      assert.equal(state.config.providers[0]?.models[0]?.mode, "deep");
      assert.equal(state.config.providers[0]?.models[0]?.effort, "high");

      // Failed persistence or failed validation must leave in-memory model entry untouched
      ctx.updateProviderModel = async () => {
        throw new Error("daemon write failed");
      };
      await assert.rejects(
        () =>
          updateConfigCommand(ctx, {
            activeModel: { providerId: "demo", name: "demo-pro" },
            effort: "low",
            serviceTier: null,
          }),
        /daemon write failed/,
      );
      const inMemoryModel = state.config.providers[0]?.models[0];
      assert.equal(inMemoryModel?.effort, "high");
      assert.equal(inMemoryModel?.serviceTier, "priority");
    });
  });
});
