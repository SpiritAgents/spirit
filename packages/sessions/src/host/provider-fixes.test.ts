import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";

import { shouldUseComposerDirectMediaTurn } from "./direct-media-turn.js";
import { updateConfigCommand, type HostModelCommandContext } from "./host-model-commands.js";
import { daemonSessionModelDiffersFromRef } from "./remote-runtime.js";
import {
  loadConfig,
  saveConfig,
  setSpiritDataDirOverride,
  type DesktopConfigFile,
} from "./storage.js";
import type { DesktopSnapshot } from "../types.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("sessions provider fixes (#10.1, #10.4, #10.10)", () => {
  it("saveConfig preserves on-disk providers[] so stale host state cannot wipe connected providers (#10.1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-sessions-save-config-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const diskConfig = {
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
    };
    await writeFile(path.join(dir, "config.json"), `${JSON.stringify(diskConfig, null, 2)}\n`);

    const staleInMemory = await loadConfig();
    staleInMemory.providers = [];
    staleInMemory.uiLocale = "en-US";
    await saveConfig(staleInMemory);

    const reloaded = JSON.parse(await readFile(path.join(dir, "config.json"), "utf8")) as {
      providers: Array<{ id: string }>;
      uiLocale?: string;
    };
    assert.equal(reloaded.providers.length, 1);
    assert.equal(reloaded.providers[0]?.id, "studio");
    assert.equal(reloaded.uiLocale, "en-US");
  });

  it("updateConfigCommand routes model-knob updates through updateProviderModel (#10.1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-sessions-update-config-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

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

    const config = await loadConfig();
    const updatedCalls: Array<{ instanceId: string; model: { name: string; effort?: string } }> =
      [];
    const ctx: HostModelCommandContext = {
      runSerialized: (work) => work(),
      ensureInitialized: async () => {},
      requireState: () => ({
        workspaceRoot: dir,
        workspaceBinding: "project",
        config,
        metadata: {
          rules: { discovered: 0, enabled: 0, entries: [] },
          skills: { discovered: 0, enabled: 0, entries: [] },
          planMetadata: { path: "", exists: false, agentMode: "agent" },
        } as never,
      }),
      activeBundle: () => ({ deferredRuntimeRefreshWhileBusy: false }),
      isRuntimeBusy: () => false,
      refreshRuntime: async () => {},
      refreshActiveModelTransportConfig: async () => {},
      refreshModelKeyPresence: async () => {},
      flushDeferredRuntimeRefreshIfIdle: async () => {},
      persistCurrentSessionIfNeeded: async () => {},
      clearActiveContextUsage: () => {},
      setLastRuntimeError: () => {},
      buildSnapshot: () => ({}) as DesktopSnapshot,
      disposeAllLspServices: async () => {},
      invalidateToolExecutors: () => {},
      applyWebToolExposureToRuntimes: async () => {},
      refreshLspSnapshot: async () => {},
      updateProviderModel: async (instanceId, model) => {
        updatedCalls.push({ instanceId, model });
      },
    };

    await updateConfigCommand(ctx, {
      activeModel: { providerId: "studio", name: "studio-pro" },
      apiBase: "",
      effort: "high",
    });

    assert.equal(updatedCalls.length, 1);
    assert.equal(updatedCalls[0]?.instanceId, "studio");
    assert.equal(updatedCalls[0]?.model.name, "studio-pro");
    assert.equal(updatedCalls[0]?.model.effort, "high");
  });

  it("shouldUseComposerDirectMediaTurn routes catalog-backed models without stored capabilities (#10.4)", () => {
    const imageRef = { providerId: "studio", name: "catalog-image-1" };
    const videoRef = { providerId: "studio", name: "catalog-video-1" };
    const unlistedImageRef = { providerId: "studio", name: "catalog-image-2" };
    const config = {
      providers: [
        {
          id: "studio",
          extensionId: "built-in/custom",
          provider: "custom",
          config: {},
          models: [
            { name: imageRef.name },
            { name: videoRef.name },
            { name: unlistedImageRef.name },
          ],
        },
      ],
      activeModel: imageRef,
      imageGenerationModel: imageRef,
      videoGenerationModel: videoRef,
    } as unknown as DesktopConfigFile;

    // Explicit slot matches work when capabilities are omitted in config.json
    assert.equal(shouldUseComposerDirectMediaTurn(config, imageRef, 0), "generate_image");
    assert.equal(shouldUseComposerDirectMediaTurn(config, videoRef, 0), "generate_video");

    // Non-slot catalog-backed image-only model routes when resolved capabilities are supplied
    assert.equal(shouldUseComposerDirectMediaTurn(config, unlistedImageRef, 0), null);
    assert.equal(
      shouldUseComposerDirectMediaTurn(config, unlistedImageRef, 0, {
        resolveModelCapabilities: (ref) =>
          ref.name === unlistedImageRef.name ? ["imageGeneration"] : undefined,
      }),
      "generate_image",
    );
  });

  it("daemonSessionModelDiffersFromRef compares both providerId and model name (#10.10)", () => {
    assert.equal(
      daemonSessionModelDiffersFromRef(
        { providerId: "provider-b", name: "shared-model" },
        "shared-model",
        "provider-a",
      ),
      true,
    );
    assert.equal(
      daemonSessionModelDiffersFromRef(
        { providerId: "provider-a", name: "shared-model" },
        "shared-model",
        "provider-a",
      ),
      false,
    );
  });
});
