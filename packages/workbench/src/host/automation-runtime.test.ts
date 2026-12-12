import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { createHostAutomationStore } from "@spiritagent/automations";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";
import { createHostExtensionManager } from "@spiritagent/extensions";
import { ServerRpcClient } from "@spiritagent/server/client";
import { startDaemon, type RunningDaemon } from "@spiritagent/server/daemon";
import { closeSharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import {
  configureServerConnector,
  resetServerConnectorForTests,
} from "@spiritagent/sessions/host/server-connector";
import {
  defaultAgentsConfig,
  defaultDreamConfig,
  defaultWebHostConfig,
  runWithSpiritDataDir,
  type DesktopConfigFile,
} from "@spiritagent/sessions/host/storage";

import { runDesktopAutomationOnce } from "./automation-runner.js";
import { buildAutomationRemoteRuntimeCreateInput } from "./automation-runtime.js";

function installEffortRecordingProviderExtension(
  root: string,
  captureFilePath: string,
): { emptyBuiltInRoot: string; extDir: string } {
  const emptyBuiltInRoot = join(root, "built-in");
  mkdirSync(join(emptyBuiltInRoot, ".spirit"), { recursive: true });
  writeFileSync(
    join(emptyBuiltInRoot, ".spirit", "marketplace.json"),
    JSON.stringify({
      schemaVersion: 1,
      name: "built-in",
      displayName: "Built-in",
      extensions: [],
    }),
  );

  const extDir = join(root, "ext-src", "effort-provider");
  mkdirSync(join(extDir, ".spirit"), { recursive: true });
  writeFileSync(
    join(extDir, "package.json"),
    JSON.stringify({ name: "effort-provider", version: "1.0.0", main: "index.mjs" }),
  );
  writeFileSync(join(extDir, "icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg"></svg>\n`);
  writeFileSync(
    join(extDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "built-in",
      name: "effort-provider",
      version: "1.0.0",
      displayName: { message: "metadata.displayName" },
      description: { message: "metadata.description" },
      keywords: [{ message: "metadata.keyword" }],
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          metadata: {
            displayName: "Effort Provider Extension",
            description: "Synthetic provider capturing resolved knobs per turn.",
            keyword: "provider",
          },
          provider: {
            displayName: "Effort Engine",
            keyLabel: "API Key",
          },
        },
      },
      manifest: {
        supportedHosts: ["cli", "desktop"],
        requestedCapabilities: ["provider"],
        contributes: {
          providers: [
            {
              id: "effort-studio",
              displayName: { message: "provider.displayName" },
              icon: { type: "file", path: "icon.svg" },
              capabilities: ["chat"],
              models: { catalog: false, manual: true },
              credentialSlots: [{ key: "apiKey", required: true }],
              connectForm: {
                fields: [
                  {
                    key: "apiKey",
                    kind: "secret",
                    target: "credential",
                    label: { message: "provider.keyLabel" },
                    required: true,
                  },
                ],
              },
            },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(extDir, "index.mjs"),
    `import { appendFileSync } from "node:fs";
export function activate() {
  return {
    providers: {
      "effort-studio": {
        async createInstance() {
          return {
            chat: {
              async *streamTurn(request) {
                appendFileSync(
                  ${JSON.stringify(captureFilePath)},
                  JSON.stringify({ purpose: request.purpose, knobs: request.knobs }) + "\\n",
                );
                yield { type: "text-delta", delta: "automation done" };
                yield {
                  type: "usage",
                  usage: { inputTokens: 10, outputTokens: 5 },
                };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: "automation done" }],
                    },
                    usage: { inputTokens: 10, outputTokens: 5 },
                  },
                };
              },
            },
          };
        },
      },
    },
  };
}
`,
  );

  return { emptyBuiltInRoot, extDir };
}

test("buildAutomationRemoteRuntimeCreateInput forwards persisted effort from reloaded definitions", async () => {
  const spiritDataDir = mkdtempSync(join(tmpdir(), "spirit-auto-runtime-input-"));
  try {
    const store = createHostAutomationStore(spiritDataDir);
    const created = await store.create({
      title: "Nightly audit",
      overview: "Inspect logs",
      trigger: { kind: "time", schedule: { kind: "hourly" } },
      workspaceRoot: spiritDataDir,
      modelRef: { providerId: "effort-studio", name: "model-alpha" },
      effort: "low",
      approvalLevel: "default",
    });

    const reloaded = await createHostAutomationStore(spiritDataDir).get(created.id);
    assert.ok(reloaded);
    const input = runWithSpiritDataDir(spiritDataDir, () =>
      buildAutomationRemoteRuntimeCreateInput({
        definition: reloaded.definition,
        config: {} as DesktopConfigFile,
        sessionId: "0196b99c-0f50-7b1a-b957-3c78223d9f01",
        runId: "run-1",
        title: "Nightly audit",
      }),
    );
    assert.equal(input.effort, "low");

    await store.update(created.id, { effort: "default" });
    const reloadedDefault = await createHostAutomationStore(spiritDataDir).get(created.id);
    assert.ok(reloadedDefault);
    const defaultInput = runWithSpiritDataDir(spiritDataDir, () =>
      buildAutomationRemoteRuntimeCreateInput({
        definition: reloadedDefault.definition,
        config: {} as DesktopConfigFile,
        sessionId: "0196b99c-0f50-7b1a-b957-3c78223d9f02",
        runId: "run-2",
        title: "Nightly audit",
      }),
    );
    assert.equal(defaultInput.effort, "default");

    await store.update(created.id, {
      modelRef: { providerId: "effort-studio", name: "model-beta" },
    });
    const reloadedCleared = await createHostAutomationStore(spiritDataDir).get(created.id);
    assert.ok(reloadedCleared);
    const clearedInput = runWithSpiritDataDir(spiritDataDir, () =>
      buildAutomationRemoteRuntimeCreateInput({
        definition: reloadedCleared.definition,
        config: {} as DesktopConfigFile,
        sessionId: "0196b99c-0f50-7b1a-b957-3c78223d9f03",
        runId: "run-3",
        title: "Nightly audit",
      }),
    );
    assert.equal("effort" in clearedInput, false);
  } finally {
    rmSync(spiritDataDir, { recursive: true, force: true });
  }
});

test("runDesktopAutomationOnce delivers saved and reloaded automation effort to daemon turns", async () => {
  const root = mkdtempSync(join(tmpdir(), "sp-auto-"));
  const workspaceRoot = join(root, "workspace");
  const spiritDataDir = join(root, "data");
  const captureFilePath = join(root, "captured-turns.jsonl");
  const previousBuiltInRoot = process.env["SPIRIT_BUILTIN_EXTENSIONS_DIR"];
  let daemon: RunningDaemon | undefined;
  let sharedClient: ServerRpcClient | undefined;

  try {
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(spiritDataDir, { recursive: true });

    const { emptyBuiltInRoot, extDir } = installEffortRecordingProviderExtension(
      root,
      captureFilePath,
    );
    const configFile: DesktopConfigFile = {
      schemaVersion: 1,
      providers: [
        {
          id: "effort-studio",
          extensionId: "built-in/effort-provider",
          provider: "effort-studio",
          config: {},
          credentials: { apiKey: { value: "test-secret" } },
          manualModels: [
            {
              name: "model-alpha",
              profile: {
                capabilities: ["languageModel"],
                effort: { values: ["low", "medium", "high"], default: "medium" },
              },
            },
          ],
          modelPreferences: {
            "model-alpha": { effort: "high" },
          },
        },
      ],
      activeModel: { providerId: "effort-studio", name: "model-alpha" },
      webHost: defaultWebHostConfig(),
      dreams: defaultDreamConfig(),
      agents: defaultAgentsConfig(),
    };
    writeFileSync(join(spiritDataDir, "config.json"), JSON.stringify(configFile));

    setKeyringStoreForTests({
      getPassword: () => undefined,
      setPassword: () => {},
      deletePassword: () => {},
    });

    process.env["SPIRIT_BUILTIN_EXTENSIONS_DIR"] = emptyBuiltInRoot;
    const extensionManager = createHostExtensionManager({
      spiritDataDir,
    });
    await extensionManager.installPreparedDirectory({ preparedDirectoryPath: extDir });

    daemon = await startDaemon({
      dataDir: spiritDataDir,
      port: 0,
      host: "127.0.0.1",
      version: "test",
    });
    const token = readFileSync(join(spiritDataDir, "server.token"), "utf8").trim();
    const url = daemon.url;

    configureServerConnector(async () => {
      sharedClient = new ServerRpcClient({ url, token });
      await sharedClient.connect();
      return { client: sharedClient };
    });

    const store = createHostAutomationStore(spiritDataDir);
    const created = await store.create({
      title: "Effort run",
      overview: "Reply briefly.",
      trigger: { kind: "time", schedule: { kind: "hourly" } },
      workspaceRoot,
      modelRef: { providerId: "effort-studio", name: "model-alpha" },
      effort: "low",
      approvalLevel: "default",
    });

    const reloadedLow = await createHostAutomationStore(spiritDataDir).get(created.id);
    assert.equal(reloadedLow?.definition.effort, "low");

    const lowRun = await runWithSpiritDataDir(spiritDataDir, () =>
      runDesktopAutomationOnce({ definition: reloadedLow!.definition, config: configFile }, {}),
    );
    assert.equal(lowRun?.status, "completed");

    await store.update(created.id, { effort: "default" });
    const reloadedDefault = await createHostAutomationStore(spiritDataDir).get(created.id);
    assert.equal(reloadedDefault?.definition.effort, "default");

    const defaultRun = await runWithSpiritDataDir(spiritDataDir, () =>
      runDesktopAutomationOnce({ definition: reloadedDefault!.definition, config: configFile }, {}),
    );
    assert.equal(defaultRun?.status, "completed");

    const captured = readFileSync(captureFilePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { purpose: string; knobs: { effort?: string } });
    const agentTurns = captured.filter((entry) => entry.purpose === "agent");
    assert.equal(agentTurns.length, 2);
    assert.equal(agentTurns[0]?.knobs.effort, "low");
    assert.equal(agentTurns[1]?.knobs.effort, undefined);

    assert.ok(sharedClient);
    await assert.rejects(
      () =>
        sharedClient!.call("session.create", {
          workspaceRoot,
          modelRef: { providerId: "effort-studio", name: "model-alpha" },
          effort: "invalid-effort",
        }),
      /invalid effort/,
    );
  } finally {
    await closeSharedDesktopServerClient();
    sharedClient?.close();
    resetServerConnectorForTests();
    await daemon?.close();
    if (previousBuiltInRoot === undefined) {
      delete process.env["SPIRIT_BUILTIN_EXTENSIONS_DIR"];
    } else {
      process.env["SPIRIT_BUILTIN_EXTENSIONS_DIR"] = previousBuiltInRoot;
    }
    setKeyringStoreForTests(undefined);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
