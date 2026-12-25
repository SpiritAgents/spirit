import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { DesktopSnapshot, ProviderModelPreferencesPatch } from "@spiritagent/api/types";
import { SPIRIT_CONFIG_SCHEMA_VERSION, type ProviderEntry } from "@spiritagent/config";
import { updateConfigCommand, type HostModelCommandContext } from "./host-model-commands.js";
import {
  loadConfig,
  runWithSpiritDataDir,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "./storage.js";

describe("updateConfigCommand (general settings)", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function withCommandHarness(
    initialConfig: Record<string, unknown>,
    ctxOverrides: Partial<HostModelCommandContext>,
    run: (args: {
      configPath: string;
      state: {
        workspaceRoot: string;
        workspaceBinding: "project";
        config: DesktopConfigFile;
        metadata: HostMetadataSummary;
      };
      ctx: HostModelCommandContext;
    }) => Promise<void>,
  ): Promise<void> {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-host-model-cmd-"));
    tempDirs.push(dataDir);
    const configPath = path.join(dataDir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION, ...initialConfig }, null, 2),
      "utf8",
    );
    await runWithSpiritDataDir(dataDir, async () => {
      const config = await loadConfig();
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
        ...ctxOverrides,
      };
      await run({ configPath, state, ctx });
    });
  }

  it("applies only model preference edits confirmed by the daemon", async () => {
    const initialProviders: ProviderEntry[] = [
      {
        id: "demo",
        extensionId: "test/demo",
        provider: "demo",
        enabled: true,
        config: { baseUrl: "https://gateway.example.invalid/v1" },
        manualModels: [
          {
            name: "demo-pro",
            profile: {
              contextLength: 128_000,
              effort: { values: ["low", "medium", "high"], default: "medium" },
            },
          },
        ],
        modelPreferences: { "demo-pro": { serviceTier: "priority" } },
      },
    ];
    const modelPatchCalls: Array<{
      instanceId: string;
      modelName: string;
      patch: ProviderModelPreferencesPatch;
    }> = [];

    await withCommandHarness(
      { providers: initialProviders, activeModel: { providerId: "demo", name: "demo-pro" } },
      {
        updateProviderModelPreferences: async (instanceId, modelName, patch) => {
          modelPatchCalls.push({ instanceId, modelName, patch });
          return {
            serviceTier: "priority",
            mode: "deep",
            ...(patch.effort && patch.effort !== null ? { effort: patch.effort } : {}),
          };
        },
      },
      async ({ configPath, state, ctx }) => {
        await updateConfigCommand(ctx, {
          activeModel: { providerId: "demo", name: "demo-pro" },
          uiLocale: "ja",
          effort: "high",
        });

        assert.deepEqual(modelPatchCalls, [
          { instanceId: "demo", modelName: "demo-pro", patch: { effort: "high" } },
        ]);

        const persisted = JSON.parse(await readFile(configPath, "utf8")) as {
          uiLocale?: string;
          providers: unknown[];
        };
        assert.equal(persisted.uiLocale, "ja");
        assert.deepEqual(persisted.providers, initialProviders);
        assert.equal(state.config.providers[0]?.modelPreferences?.["demo-pro"]?.mode, "deep");
        assert.equal(state.config.providers[0]?.modelPreferences?.["demo-pro"]?.effort, "high");

        ctx.updateProviderModelPreferences = async () => {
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
        const inMemoryPrefs = state.config.providers[0]?.modelPreferences?.["demo-pro"];
        assert.equal(inMemoryPrefs?.effort, "high");
        assert.equal(inMemoryPrefs?.serviceTier, "priority");
      },
    );
  });

  it("keeps the saved default when updating settings from a thread running another provider", async () => {
    const activeModel = { providerId: "one", name: "shared" };
    const threadModel = { providerId: "two", name: "shared" };
    await withCommandHarness(
      {
        providers: ["one", "two"].map((id) => ({
          id,
          extensionId: "test/demo",
          provider: "demo",
          config: {},
          manualModels: [{ name: "shared" }],
        })),
        activeModel,
      },
      { activeBundle: () => ({ activeModel: threadModel, runtime: { threadModel } }) },
      async ({ state, ctx }) => {
        state.config.activeModel = threadModel;
        await updateConfigCommand(ctx, { uiLocale: "ja", composerPredictions: false });
        assert.deepEqual(state.config.activeModel, threadModel);
        assert.deepEqual(ctx.activeBundle().activeModel, threadModel);
        const saved = await loadConfig();
        assert.equal(saved.uiLocale, "ja");
        assert.equal(saved.composerPredictions, false);
        assert.deepEqual(saved.activeModel, activeModel);

        const emptyModel = { providerId: "", name: "" };
        await updateConfigCommand(ctx, { activeModel: emptyModel });
        assert.deepEqual(state.config.activeModel, emptyModel);
        assert.deepEqual((await loadConfig()).activeModel, emptyModel);
      },
    );
  });

  it("validates unavailable model references only when changing them or their settings", async () => {
    const ref = (name: string) => ({ providerId: "demo", name });
    const inspectedCalls: Array<{ providerId: string; name: string }> = [];

    await withCommandHarness(
      {
        providers: [
          { id: "demo", extensionId: "test/demo", provider: "demo", enabled: true, config: {} },
        ],
        activeModel: ref("delisted-active"),
        systemNotifications: true,
      },
      {
        resolveInspectedModel: async (target) => {
          inspectedCalls.push(target);
          if (target.providerId === "demo" && target.name === "valid-active") {
            return {
              name: "valid-active",
              inCatalog: true,
              isManual: false,
              profileSource: "catalog",
              profile: { name: "valid-active", source: "catalog", capabilities: ["languageModel"] },
            };
          }
          return undefined;
        },
      },
      async ({ state, ctx }) => {
        await updateConfigCommand(ctx, {
          activeModel: ref("delisted-active"),
          systemNotifications: false,
        });
        assert.equal(state.config.systemNotifications, false);
        assert.deepEqual(state.config.activeModel, ref("delisted-active"));
        assert.deepEqual(inspectedCalls, []);

        await assert.rejects(
          () => updateConfigCommand(ctx, { activeModel: ref("delisted-active"), effort: "high" }),
          /delisted-active/,
        );

        inspectedCalls.length = 0;
        await updateConfigCommand(ctx, { activeModel: ref("valid-active") });
        assert.deepEqual(state.config.activeModel, ref("valid-active"));
        assert.deepEqual(inspectedCalls, [ref("valid-active")]);

        await assert.rejects(
          () => updateConfigCommand(ctx, { activeModel: ref("new-missing-active") }),
          /new-missing-active/,
        );
      },
    );
  });
});
