import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { createLlmMessageContentFromText, type LlmMessage } from "@spiritagent/agent-core";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import type { ProviderUserContentPart } from "@spiritagent/provider";

import {
  SessionTitleService,
  type SessionTitleProviderRuntime,
} from "../src/session-title-service.js";

function makeConfig(overrides?: Partial<ExtensionSpiritConfigFile>): ExtensionSpiritConfigFile {
  return {
    schemaVersion: 1,
    activeModel: { providerId: "local-instance", name: "model-alpha" },
    providers: [
      {
        id: "local-instance",
        extensionId: "test-ext",
        provider: "test-provider",
        enabled: true,
        config: {},
        manualModels: [{ name: "model-alpha" }],
      },
    ],
    ...overrides,
  };
}

function createMockRuntime(options: {
  config?: ExtensionSpiritConfigFile;
  capabilities?: readonly ("image" | "video")[];
  generatedValue?: unknown;
  generateError?: Error;
  inspectInstances?: () => unknown[];
  refreshCatalog?: SessionTitleProviderRuntime["registry"]["refreshCatalog"];
  onGenerate?: (req: {
    instanceId: string;
    modelName: string;
    messages: readonly { content: readonly ProviderUserContentPart[] }[];
  }) => void;
  delayMs?: number;
}): {
  runtime: SessionTitleProviderRuntime;
  allowedFiles: string[];
  releasedCount: () => number;
} {
  const allowedFiles: string[] = [];
  let released = 0;
  const config = options.config ?? makeConfig();

  const runtime: SessionTitleProviderRuntime = {
    readExtensionConfigOrEmpty: async () => config,
    registry: {
      inspectInstances: (async () =>
        options.inspectInstances?.() ?? [
          {
            id: "local-instance",
            extensionId: "test-ext",
            provider: "test-provider",
            enabled: true,
            status: "ready",
            credentialsConfigured: true,
            contribution: { defaultDisplayName: "Local Provider" },
            models: [
              {
                name: "model-alpha",
                inCatalog: false,
                isManual: true,
                profile: {
                  id: "model-alpha",
                  capabilities: [...(options.capabilities ?? [])],
                },
              },
            ],
          },
        ]) as unknown as SessionTitleProviderRuntime["registry"]["inspectInstances"],
      ...(options.refreshCatalog ? { refreshCatalog: options.refreshCatalog } : {}),
      generateJsonSchema: (async (_cfg, req) => {
        options.onGenerate?.(
          req as unknown as {
            instanceId: string;
            modelName: string;
            messages: readonly { content: readonly ProviderUserContentPart[] }[];
          },
        );
        if (options.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        if (options.generateError) {
          throw options.generateError;
        }
        return { value: options.generatedValue ?? { title: "Refactor Host Service" } };
      }) as SessionTitleProviderRuntime["registry"]["generateJsonSchema"],
    },
    assets: {
      allowRequestAsset: (input) => {
        if ("filePath" in input && input.filePath) {
          allowedFiles.push(input.filePath);
        }
        return {
          id: `asset://${allowedFiles.length}`,
          release: () => {
            released += 1;
          },
        };
      },
    },
  };

  return { runtime, allowedFiles, releasedCount: () => released };
}

describe("SessionTitleService", () => {
  it("generates a normalized session title via providerRuntime", async () => {
    const { runtime } = createMockRuntime({
      generatedValue: { title: "  Split Daemon Handlers  " },
    });
    const service = new SessionTitleService({ providerRuntime: runtime });
    const result = await service.generateTitle({
      userText: "Please split daemon handlers into submodules.",
    });
    assert.deepEqual(result, {
      title: "Split Daemon Handlers",
      modelName: "model-alpha",
    });
  });

  it("falls back to seed title when no providers are configured", async () => {
    const { runtime } = createMockRuntime({
      config: { schemaVersion: 1, providers: [] },
    });
    const service = new SessionTitleService({ providerRuntime: runtime });
    const result = await service.generateTitle({
      userText: "Inspect host service decoders",
    });
    assert.equal(result?.modelName, "");
    assert.ok(result && result.title.length > 0);
  });

  it("allows absolute media assets and always releases handles even on error", async () => {
    let observedParts: readonly ProviderUserContentPart[] = [];
    const { runtime, allowedFiles, releasedCount } = createMockRuntime({
      capabilities: ["image"],
      generateError: new Error("provider unavailable"),
      onGenerate: (req) => {
        observedParts = req.messages[0]?.content ?? [];
      },
    });
    const service = new SessionTitleService({ providerRuntime: runtime });
    await assert.rejects(
      service.generateTitle({
        userText: "Describe this screenshot",
        imagePaths: ["/abs/path/shot.png"],
      }),
      /provider unavailable/,
    );
    assert.deepEqual(allowedFiles, ["/abs/path/shot.png"]);
    assert.equal(releasedCount(), 1);
    assert.equal(
      observedParts.some((part) => part.type === "image" && part.asset?.id === "asset://1"),
      true,
    );
  });

  it("returns undefined immediately when aborted", async () => {
    const { runtime } = createMockRuntime({});
    const service = new SessionTitleService({ providerRuntime: runtime });
    const controller = new AbortController();
    controller.abort();
    const result = await service.generateTitle({
      userText: "Hello",
      signal: controller.signal,
    });
    assert.equal(result, undefined);
  });

  it("schedules only on the first user turn and logs warnings on error", async () => {
    const warnings: string[] = [];
    const { runtime } = createMockRuntime({
      generateError: new Error("upstream timeout"),
    });
    const service = new SessionTitleService({
      providerRuntime: runtime,
      warn: (msg, detail) => warnings.push(`${msg} ${detail}`),
    });

    const firstTurnSkipped: string[] = [];
    const twoUserTurns: LlmMessage[] = [
      { role: "user", content: createLlmMessageContentFromText("first") },
      { role: "assistant", content: createLlmMessageContentFromText("reply") },
      { role: "user", content: createLlmMessageContentFromText("second") },
    ];
    service.scheduleIfNeeded({
      sessionId: "s-skip",
      history: twoUserTurns,
      userText: "second",
      onGenerated: (title) => {
        firstTurnSkipped.push(title);
      },
    });
    await service.shutdown();
    assert.deepEqual(firstTurnSkipped, []);
    assert.deepEqual(warnings, []);

    const failedTurnTitles: string[] = [];
    service.scheduleIfNeeded({
      sessionId: "s-fail",
      history: [{ role: "user", content: createLlmMessageContentFromText("first prompt") }],
      userText: "first prompt",
      onGenerated: (title) => {
        failedTurnTitles.push(title);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await service.shutdown();
    assert.deepEqual(failedTurnTitles, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /upstream timeout/);
  });

  it("cancels in-flight generation when cancel() is called", async () => {
    const { runtime } = createMockRuntime({
      generatedValue: { title: "Should Not Deliver" },
      delayMs: 40,
    });
    const service = new SessionTitleService({ providerRuntime: runtime });
    const delivered: string[] = [];
    service.scheduleIfNeeded({
      sessionId: "s-cancel",
      history: [{ role: "user", content: createLlmMessageContentFromText("start") }],
      userText: "start",
      onGenerated: (title) => delivered.push(title),
    });
    service.cancel("s-cancel");
    await service.shutdown();
    assert.deepEqual(delivered, []);
  });

  it("hydrates a cold-cache secondaryLanguageModel catalog before resolving the title model", async () => {
    let hydrated = false;
    const refreshCalls: Array<{ instanceId: string; force?: boolean }> = [];
    const usedTargets: Array<{ instanceId: string; modelName: string }> = [];
    const base = makeConfig();
    const { runtime } = createMockRuntime({
      config: {
        ...base,
        secondaryLanguageModel: { providerId: "catalog-helper", name: "helper-mini" },
        providers: [
          ...base.providers,
          {
            id: "catalog-helper",
            extensionId: "test-ext",
            provider: "catalog-provider",
            enabled: true,
            config: {},
          },
        ],
      },
      generatedValue: { title: "Hydrated Secondary Title" },
      inspectInstances: () => [
        {
          id: "local-instance",
          enabled: true,
          status: "ready",
          credentialsConfigured: true,
          models: [{ name: "model-alpha", profile: { capabilities: ["languageModel"] } }],
        },
        {
          id: "catalog-helper",
          enabled: true,
          status: "ready",
          credentialsConfigured: true,
          catalog: { state: hydrated ? "ready" : "unloaded", refreshing: false, stale: false },
          models: hydrated
            ? [{ name: "helper-mini", profile: { capabilities: ["languageModel"] } }]
            : [],
        },
      ],
      refreshCatalog: (async (_cfg, instanceId, opts) => {
        refreshCalls.push({
          instanceId,
          ...(opts?.force !== undefined ? { force: opts.force } : {}),
        });
        hydrated = true;
      }) as NonNullable<SessionTitleProviderRuntime["registry"]["refreshCatalog"]>,
      onGenerate: (req) =>
        usedTargets.push({ instanceId: req.instanceId, modelName: req.modelName }),
    });

    const service = new SessionTitleService({ providerRuntime: runtime });
    const result = await service.generateTitle({ userText: "Warm up secondary catalog" });
    assert.deepEqual(refreshCalls, [{ instanceId: "catalog-helper", force: false }]);
    assert.deepEqual(usedTargets, [{ instanceId: "catalog-helper", modelName: "helper-mini" }]);
    assert.deepEqual(result, { title: "Hydrated Secondary Title", modelName: "helper-mini" });
  });
});
