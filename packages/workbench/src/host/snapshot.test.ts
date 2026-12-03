import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { modelRefKey } from "@spiritagent/config";

import { buildDesktopSnapshot } from "./snapshot.js";

describe("buildDesktopSnapshot modelKeyPresence lookup", () => {
  it("looks up keyConfigured by modelRefKey(model.ref) instead of bare model.name", () => {
    const refA = { providerId: "provider-a", name: "shared-model" };
    const refB = { providerId: "provider-b", name: "shared-model" };

    const snapshot = buildDesktopSnapshot({
      sessionListRevision: 1,
      workspaceRoot: "/workspace",
      config: {
        schemaVersion: 1,
        providers: [
          {
            id: "provider-a",
            apiBase: "https://a.invalid/v1",
            models: [{ name: "shared-model" }],
          },
          {
            id: "provider-b",
            apiBase: "https://b.invalid/v1",
            models: [{ name: "shared-model" }],
          },
        ],
        activeModel: refA,
        recentWorkspaces: [],
        dreams: { enabled: false, debugMode: false },
        agents: {
          lsp: { enabled: true },
          codeCompletion: { enabled: true },
          attribution: { commit: { enabled: false }, pr: { enabled: false } },
          providerTools: { enabled: true },
          webFetch: { enabled: true },
        },
        webHost: { enabled: false, host: "127.0.0.1", port: 7788, devices: [] },
      } as never,
      git: {
        isGitRepository: false,
        branch: "",
        branches: [],
        dirty: false,
        changedFiles: 0,
        ahead: 0,
        behind: 0,
      } as never,
      metadata: {
        rules: { discovered: 0, enabled: 0, entries: [] },
        skills: { discovered: 0, enabled: 0, entries: [] },
        planMetadata: { path: "", exists: false, agentMode: "agent", planMode: false },
      } as never,
      plan: { path: "", exists: false, agentMode: "agent", planMode: false } as never,
      extensionsList: [],
      extensionCss: [],
      dreamCollectorStatus: { state: "idle", pendingCount: 0, processedCount: 0 },
      runtimeReady: true,
      modelKeyPresence: {
        [modelRefKey(refA)]: true,
        [modelRefKey(refB)]: false,
      },
      activeApiKeyConfigured: true,
      mcpStatus: { state: "idle", servers: [] } as never,
      mcpServers: [],
      hooksList: [],
      lsp: { enabled: true, servers: [] } as never,
      conversation: { messages: [], isBusy: false } as never,
      automationsList: [],
    });

    const modelA = snapshot.config.models.find((m) => m.ref.providerId === "provider-a");
    const modelB = snapshot.config.models.find((m) => m.ref.providerId === "provider-b");
    assert.equal(modelA?.keyConfigured, true);
    assert.equal(modelB?.keyConfigured, false);
  });
});
