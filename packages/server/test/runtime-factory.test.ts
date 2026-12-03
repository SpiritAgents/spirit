import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  deriveSessionPromptCacheKey,
  getTransportConfigPromptCacheKey,
} from "@spiritagent/agent-core";
import {
  providerInternalKeyAccount,
  setKeyringStoreForTests,
} from "@spiritagent/config/credentials";

import { createServerRuntime } from "../src/runtime-factory.js";

const fixtures = [
  {
    providerId: "moonshot-ai",
    sdk: "@ai-sdk/moonshotai",
    apiBase: "https://api.moonshot.cn/v1",
    model: "kimi-k3",
  },
  {
    providerId: "kimi-code",
    sdk: "@ai-sdk/openai-compatible",
    apiBase: "https://api.kimi.com/coding/v1",
    model: "k3",
  },
  {
    providerId: "vercel-ai-gateway",
    sdk: "@ai-sdk/gateway",
    apiBase: "https://ai-gateway.vercel.sh/v1",
    defaultTransport: "open-responses",
    options: { applyPatch: true },
    model: "openai/gpt-5.4",
  },
] as const;

for (const fixture of fixtures) {
  test(`server export uses the config provider id for ${fixture.providerId}`, async () => {
    const spiritDataDir = mkdtempSync(join(tmpdir(), "rf-"));
    const workspaceRoot = mkdtempSync(join(tmpdir(), "spirit-server-host-prompt-ws-"));
    writeFileSync(
      join(spiritDataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        providers: [
          {
            id: fixture.providerId,
            apiBase: fixture.apiBase,
            sdk: fixture.sdk,
            models: [{ name: fixture.model }],
          },
        ],
        activeModel: { providerId: fixture.providerId, name: fixture.model },
      }),
    );
    setKeyringStoreForTests({
      getPassword: (_service, account) =>
        account === providerInternalKeyAccount(fixture.providerId) ? "test-key" : undefined,
      setPassword: () => {},
      deletePassword: () => {},
    });

    let result: Awaited<ReturnType<typeof createServerRuntime>> | undefined;
    try {
      const sessionId = randomUUID();
      result = await createServerRuntime({
        workspaceRoot,
        spiritDataDir,
        sessionId,
        hostKind: "desktop",
        approvalLevel: "default",
        onEvent: () => {},
      });
      assert.equal(
        getTransportConfigPromptCacheKey(result.transportConfig),
        deriveSessionPromptCacheKey(sessionId),
      );
      const exported = (await result.exportState()) as {
        systemPrompts: Record<string, unknown>;
      };
      const prompt = exported.systemPrompts.tool_agent;
      assert.ok(typeof prompt === "string");
      assert.match(
        prompt,
        new RegExp(`The user's model is ${fixture.model} from ${fixture.providerId}\\.`),
      );
      assert.doesNotMatch(prompt, /@ai-sdk\//);
      if (fixture.providerId === "vercel-ai-gateway") {
        assert.equal(exported.systemPrompts.applyPatchFileTools, undefined);
      }
    } finally {
      await result?.dispose();
      setKeyringStoreForTests(undefined);
    }
  });
}
