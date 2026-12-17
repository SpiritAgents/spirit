import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "vitest";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import { collectAutomationTriggerContributions } from "./automation-triggers.js";
import { createHostExtensionManager, installPreparedExtensionDirectory } from "./index.js";
import type { ExtensionStateStore } from "./storage.js";

async function writeTriggerPackage(
  packageDir: string,
  options?: {
    manifestOverrides?: Record<string, unknown>;
    triggerOverrides?: Record<string, unknown>;
  },
): Promise<void> {
  const trigger = {
    id: "activity",
    name: "Repository Activity",
    description: "React to new repository activity.",
    icon: { type: "spirit", name: "globe" },
    configuration: "menu",
    inputSchema: {
      type: "object",
      properties: { repository: { type: "string" } },
      required: ["repository"],
      additionalProperties: false,
    },
    authorization: "oauth",
    ...options?.triggerOverrides,
  };
  await writePreparedExtension(packageDir, {
    name: "trigger-demo",
    manifest: {
      requestedCapabilities: ["secret-storage", "automation-triggers"],
      secretSlots: ["oauthAccessToken"],
      contributes: {
        authorizations: [{ id: "oauth", action: "authorize", secretSlots: ["oauthAccessToken"] }],
        automationTriggers: [trigger],
      },
      ...options?.manifestOverrides,
    },
    mainCode: `export function activate() {
      return {
        automationTriggers: {
          activity: {
            validate({ config }) {
              return { config, label: "Activity: " + config.repository };
            },
            menu({ path, query, page }) {
              return {
                items: [{
                  action: "select",
                  id: "repo",
                  label: "Repository",
                  config: { repository: query || "spirit", event: path[0] || "created", page: page },
                }],
              };
            },
            poll({ triggers }) {
              return {
                results: triggers.map((trigger) => ({
                  automationId: trigger.automationId,
                  checkpoint: { cursor: 1 },
                })),
              };
            },
          },
        },
      };
    }\n`,
  });
}

function stateStore(): ExtensionStateStore {
  return {
    async loadSettings() {
      return {};
    },
    async saveSettings() {},
    async loadSecret() {
      return "token";
    },
  };
}

async function installTrigger(options?: Parameters<typeof writeTriggerPackage>[1]) {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const packageDir = join(preparedRoot, "trigger-demo");
  await writeTriggerPackage(packageDir, options);
  const installed = await installPreparedExtensionDirectory(
    { spiritDataDir },
    { preparedDirectoryPath: packageDir },
  );
  return { spiritDataDir, installed };
}

test("Automation trigger contributions register namespaced kinds and invoke their provider", async () => {
  const current = await installTrigger();
  const manager = createHostExtensionManager({
    spiritDataDir: current.spiritDataDir,
    stateStore: stateStore(),
  });
  const [registered] = collectAutomationTriggerContributions(await manager.list());
  assert.equal(registered?.kind, "extension:personal/trigger-demo/activity");
  assert.equal(registered?.extensionId, current.installed.id);
  assert.equal(registered?.authorization, "oauth");

  const validation = await manager.validateAutomationTrigger({
    extensionId: current.installed.id,
    contributionId: "activity",
    config: { repository: "spirit" },
    host: {},
  });
  assert.deepEqual(validation, {
    config: { repository: "spirit" },
    label: "Activity: spirit",
  });

  const menu = await manager.invokeAutomationTriggerMenu({
    extensionId: current.installed.id,
    contributionId: "activity",
    path: ["created"],
    query: "spi",
    page: 1,
    signal: new AbortController().signal,
    host: {},
  });
  assert.equal(menu.items[0]?.action, "select");

  const poll = await manager.invokeAutomationTriggerPoll({
    extensionId: current.installed.id,
    contributionId: "activity",
    triggers: [{ automationId: "automation-1", config: { repository: "spirit" } }],
    signal: new AbortController().signal,
    host: {},
  });
  assert.deepEqual(poll.results, [{ automationId: "automation-1", checkpoint: { cursor: 1 } }]);
});

test("Automation trigger declarations reject missing capabilities and unknown references", async () => {
  for (const [options, error] of [
    [
      { manifestOverrides: { requestedCapabilities: ["secret-storage"] } },
      /automation-triggers capability/,
    ],
    [{ triggerOverrides: { authorization: "missing" } }, /unknown authorization/],
    [
      { triggerOverrides: { inputSchema: { type: "object", $ref: "#/definitions/config" } } },
      /self-contained/,
    ],
  ] as const) {
    await assert.rejects(() => installTrigger(options), error);
  }
});
