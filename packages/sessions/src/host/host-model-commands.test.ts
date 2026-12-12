import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import type {
  DesktopSnapshot,
  ProviderModelPreferencesPatch,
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

  it("updates general settings without apiBase or apiKey, never writes keyring credentials, and emits field-level model patches", async () => {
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
        // Even if a legacy client sneaks apiBase/apiKey onto the raw request, general settings must ignore them
        await updateConfigCommand(ctx, {
          activeModel: { providerId: "demo", name: "demo-pro" },
          uiLocale: "ja",
          effort: "high",
          apiBase: "https://legacy.example.invalid/v1",
          apiKey: "sk-must-never-be-written",
        } as unknown as UpdateConfigRequest);

        assert.equal(mockSetKeyringPassword.mock.calls.length, 0);
        assert.deepEqual(modelPatchCalls, [
          { instanceId: "demo", modelName: "demo-pro", patch: { effort: "high" } },
        ]);

        const persisted = JSON.parse(await readFile(configPath, "utf8")) as {
          uiLocale?: string;
          providers: unknown[];
        };
        assert.equal(persisted.uiLocale, "ja");
        assert.deepEqual(persisted.providers, initialProviders);
        // In-memory model preferences adopt concurrent edits merged by the daemon (e.g. mode: "deep")
        assert.equal(state.config.providers[0]?.modelPreferences?.["demo-pro"]?.mode, "deep");
        assert.equal(state.config.providers[0]?.modelPreferences?.["demo-pro"]?.effort, "high");

        // Failed persistence or failed validation must leave in-memory model preferences untouched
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

  it("allows saving unrelated settings and switching activeModel when unchanged role refs are unavailable, while still rejecting new unavailable refs or knob patches on unavailable activeModel", async () => {
    const ref = (name: string) => ({ providerId: "demo", name });
    const inspectedCalls: Array<{ providerId: string; name: string }> = [];

    await withCommandHarness(
      {
        providers: [
          { id: "demo", extensionId: "test/demo", provider: "demo", enabled: true, config: {} },
        ],
        activeModel: ref("delisted-active"),
        secondaryLanguageModel: ref("delisted-secondary"),
        imageGenerationModel: ref("delisted-image"),
        videoGenerationModel: ref("delisted-video"),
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
        const preservedRoles = {
          secondaryLanguageModel: ref("delisted-secondary"),
          imageGenerationModel: ref("delisted-image"),
          videoGenerationModel: ref("delisted-video"),
        };

        // 1. Saving unrelated settings succeeds even when activeModel and all optional role refs are delisted.
        await updateConfigCommand(ctx, {
          activeModel: ref("delisted-active"),
          ...preservedRoles,
          systemNotifications: false,
        });
        assert.equal(state.config.systemNotifications, false);
        assert.deepEqual(state.config.activeModel, ref("delisted-active"));
        assert.deepEqual(inspectedCalls, []);

        // 2. Patching knobs on an unavailable activeModel still fails cleanly.
        await assert.rejects(
          () => updateConfigCommand(ctx, { activeModel: ref("delisted-active"), effort: "high" }),
          /delisted-active/,
        );

        // 3. Switching activeModel to a valid model succeeds even when optional role refs remain unavailable.
        inspectedCalls.length = 0;
        await updateConfigCommand(ctx, { activeModel: ref("valid-active"), ...preservedRoles });
        assert.deepEqual(state.config.activeModel, ref("valid-active"));
        assert.deepEqual(inspectedCalls, [ref("valid-active")]);

        // 4. Changing any role ref to a NEW unavailable model still fails.
        for (const [key, missingName] of [
          ["activeModel", "new-missing-active"],
          ["secondaryLanguageModel", "new-missing-secondary"],
          ["imageGenerationModel", "new-missing-image"],
          ["videoGenerationModel", "new-missing-video"],
        ] as const) {
          await assert.rejects(
            () =>
              updateConfigCommand(ctx, {
                activeModel: ref("valid-active"),
                [key]: ref(missingName),
              }),
            new RegExp(missingName),
          );
        }
      },
    );
  });
});
