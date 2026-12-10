import assert from "node:assert/strict";
import { describe, it } from "vitest";

import type { DesktopGitSnapshot } from "@spiritagent/api/types";
import { modelRefKey } from "@spiritagent/config";
import { resolvePaneModelProjection } from "@spiritagent/sessions/host/active-model-sync";
import { resolvePaneWorkspaceProjection } from "@spiritagent/sessions/host/host-pane-workspace";
import { buildPaneSessionSlice } from "@spiritagent/sessions/host/pane-snapshot";
import { createEmptySessionBundle } from "@spiritagent/sessions/host/session-bundle";

import { buildDesktopSnapshot, projectDesktopSnapshotForPaneSlice } from "./snapshot.js";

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

describe("projectDesktopSnapshotForPaneSlice", () => {
  it("projects isolated session conversation, workspace, and activeModel without mutating foreground fields", () => {
    const foregroundRef = { providerId: "provider-a", name: "model-alpha" };
    const remoteRef = { providerId: "provider-b", name: "model-beta" };

    const base = buildDesktopSnapshot({
      sessionListRevision: 3,
      workspaceRoot: "/workspace/desktop-foreground",
      config: {
        schemaVersion: 1,
        providers: [
          { id: "provider-a", apiBase: "https://a.invalid/v1", models: [{ name: "model-alpha" }] },
          { id: "provider-b", apiBase: "https://b.invalid/v1", models: [{ name: "model-beta" }] },
        ],
        activeModel: foregroundRef,
        recentWorkspaces: [],
        dreams: { enabled: false, debugMode: false },
        agents: {
          lsp: { enabled: true },
          codeCompletion: { enabled: true },
          attribution: { commit: { enabled: false }, pr: { enabled: false } },
          providerTools: { enabled: true },
          webFetch: { enabled: true },
        },
        webHost: { enabled: true, host: "127.0.0.1", port: 7788, devices: [] },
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
      modelKeyPresence: {},
      activeApiKeyConfigured: true,
      mcpStatus: { state: "idle", servers: [] } as never,
      mcpServers: [],
      hooksList: [],
      lsp: { enabled: true, servers: [] } as never,
      conversation: { revision: 1, messages: [], isBusy: false } as never,
      activeSession: { sessionId: "desktop-session", displayName: "Desktop Thread" },
      automationsList: [],
    });

    const remoteConversation = {
      revision: 9,
      messages: [{ id: 1, role: "user", content: "Hello from iOS", pending: false }],
      isBusy: true,
    } as never;

    const projected = projectDesktopSnapshotForPaneSlice(base, {
      conversation: remoteConversation,
      activeSession: { sessionId: "ios-session", displayName: "Remote Thread" },
      isForegroundActive: false,
      workspaceRoot: "/workspace/remote-project",
      workspaceBinding: "project",
      activeModel: remoteRef,
    });

    assert.equal(projected.activeSession?.sessionId, "ios-session");
    assert.equal(projected.conversation.revision, 9);
    assert.equal(projected.workspaceRoot, "/workspace/remote-project");
    assert.equal(projected.workspaceBinding, "project");
    assert.deepEqual(projected.config.activeModel, remoteRef);
    assert.deepEqual(base.config.activeModel, foregroundRef);
  });

  it("projects workspaceRoot, workspaceBinding, git, and config.activeModel through buildPaneSessionSlice", () => {
    const foregroundRef = { providerId: "provider-a", name: "model-alpha" };
    const remoteRef = { providerId: "provider-b", name: "model-beta" };

    const foregroundGit: DesktopGitSnapshot = {
      revision: 2,
      isRepository: true,
      hasChanges: true,
      branch: "main",
      branches: ["main", "develop"],
      aheadCount: 1,
      behindCount: 0,
      needsPush: true,
      workLocation: "local",
    };

    const remoteScopedGit: DesktopGitSnapshot = {
      revision: 5,
      isRepository: true,
      hasChanges: false,
      branch: "feat/isolated",
      branches: ["main", "feat/isolated"],
      aheadCount: 0,
      behindCount: 2,
      needsPush: false,
      workLocation: "local",
    };

    const config = {
      schemaVersion: 1,
      providers: [
        { id: "provider-a", apiBase: "https://a.invalid/v1", models: [{ name: "model-alpha" }] },
        { id: "provider-b", apiBase: "https://b.invalid/v1", models: [{ name: "model-beta" }] },
      ],
      activeModel: foregroundRef,
      workspaceBinding: "project" as const,
      recentWorkspaces: [],
      dreams: { enabled: false, debugMode: false },
      agents: {
        lsp: { enabled: true },
        codeCompletion: { enabled: true },
        attribution: { commit: { enabled: false }, pr: { enabled: false } },
        providerTools: { enabled: true },
        webFetch: { enabled: true },
      },
      webHost: { enabled: true, host: "127.0.0.1", port: 7788, devices: [] },
    };

    const hostState = {
      workspaceRoot: "/workspace/desktop-foreground",
      workspaceBinding: "project" as const,
      git: foregroundGit,
      config: config as never,
    };

    const base = buildDesktopSnapshot({
      sessionListRevision: 4,
      workspaceRoot: hostState.workspaceRoot,
      config: hostState.config,
      git: hostState.git,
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
      modelKeyPresence: {},
      activeApiKeyConfigured: true,
      mcpStatus: { state: "idle", servers: [] } as never,
      mcpServers: [],
      hooksList: [],
      lsp: { enabled: true, servers: [] } as never,
      conversation: { revision: 1, messages: [], isBusy: false } as never,
      activeSession: { sessionId: "desktop-session", displayName: "Desktop Thread" },
      automationsList: [],
    });

    const remoteBundle = createEmptySessionBundle("/workspace/remote-project", {
      id: "remote-session",
    });
    remoteBundle.workspaceBinding = "none";
    remoteBundle.activeModel = remoteRef;
    remoteBundle.scopedGit = remoteScopedGit;
    remoteBundle.pendingGitBranch = "feat/isolated-next";
    remoteBundle.workLocation = "worktree";
    remoteBundle.conversationRevision = 6;
    remoteBundle.activeSession = {
      sessionId: "remote-session",
      displayName: "Remote Thread",
      kind: "stored",
    };

    const paneWorkspace = resolvePaneWorkspaceProjection({
      bundle: remoteBundle,
      state: hostState,
      isForegroundActive: false,
    });
    const paneModel = resolvePaneModelProjection({
      bundle: remoteBundle,
      state: hostState,
      isForegroundActive: false,
    });

    const slice = buildPaneSessionSlice({
      bundle: remoteBundle,
      isForegroundActive: false,
      ...(paneWorkspace ? { paneWorkspace } : {}),
      ...(paneModel ? { paneModel } : {}),
    });

    const projected = projectDesktopSnapshotForPaneSlice(base, slice, remoteBundle.activeSession);

    assert.equal(projected.activeSession?.sessionId, "remote-session");
    assert.equal(projected.conversation.revision, 6);
    assert.equal(projected.workspaceRoot, "/workspace/remote-project");
    assert.equal(projected.workspaceBinding, "none");
    assert.deepEqual(projected.git, {
      ...remoteScopedGit,
      workLocation: "worktree",
      selectedBranch: "feat/isolated-next",
    });
    assert.deepEqual(projected.config.activeModel, remoteRef);

    // Foreground snapshot remains unchanged.
    assert.equal(base.workspaceRoot, "/workspace/desktop-foreground");
    assert.equal(base.workspaceBinding, "project");
    assert.deepEqual(base.git, foregroundGit);
    assert.deepEqual(base.config.activeModel, foregroundRef);
  });
});
