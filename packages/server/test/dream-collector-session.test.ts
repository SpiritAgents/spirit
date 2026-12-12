import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";

import { toolNamesFromDefinitions } from "@spiritagent/agent-core";
import {
  setKeyringStoreForTests,
  providerInternalSlotAccount,
} from "@spiritagent/config/credentials";

import { createServerRuntime } from "../src/runtime-factory.js";

const TEST_TMP_ROOT = process.platform === "win32" ? tmpdir() : "/tmp";

function freshDataDir(): string {
  const dir = mkdtempSync(join(TEST_TMP_ROOT, "sd-"));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "openai",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
          manualModels: [{ name: "gpt-4o-mini" }],
        },
      ],
      activeModel: { providerId: "openai", name: "gpt-4o-mini" },
    }),
  );
  return dir;
}

function withMockKeyring(run: () => Promise<void>): Promise<void> {
  const store = new Map<string, string>();
  setKeyringStoreForTests({
    getPassword: (service, account) => store.get(`${service}/${account}`),
    setPassword: (service, account, password) => {
      store.set(`${service}/${account}`, password);
    },
    deletePassword: (service, account) => {
      store.delete(`${service}/${account}`);
    },
  });
  store.set(`Spirit/${providerInternalSlotAccount("openai", "apiKey")}`, "test-key");
  return run().finally(() => setKeyringStoreForTests(undefined));
}

describe("dream-collector session", () => {
  it("createServerRuntime exposes dream-only tool definitions", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const workspaceRoot = mkdtempSync(join(TEST_TMP_ROOT, "sw-"));
      const result = await createServerRuntime({
        workspaceRoot,
        spiritDataDir: dataDir,
        sessionId: randomUUID(),
        hostKind: "desktop",
        approvalLevel: "default",
        sessionKind: "dream-collector",
        dreamScope: { workspaceRoot, gitBranch: "main" },
        dreamSourceSession: {
          sessionId: "11111111-1111-4111-8111-111111111111",
          displayName: "Source chat",
          savedAtUnixMs: Date.now(),
        },
        modelRef: { providerId: "openai", name: "gpt-4o-mini" },
        onEvent: () => {},
      });

      const toolNames = toolNamesFromDefinitions(result.toolExecutor.toolDefinitionsJson());
      assert.deepEqual([...toolNames], ["execute"]);
      assert.deepEqual(
        result.toolExecutor
          .codeModeToolDescriptors()
          .map((descriptor) => descriptor.canonicalName)
          .sort(),
        ["dream_delete", "dream_list", "dream_read", "dream_record", "dream_update"],
      );
      assert.equal(result.enabledRules.length, 0);
      assert.equal(result.enabledSkillCatalog.length, 0);

      const beforeToolNames = toolNamesFromDefinitions(result.toolExecutor.toolDefinitionsJson());
      await result.reloadHostMetadata("plan");
      const afterToolNames = toolNamesFromDefinitions(result.toolExecutor.toolDefinitionsJson());
      assert.deepEqual(afterToolNames, beforeToolNames);
    });
  });
});
