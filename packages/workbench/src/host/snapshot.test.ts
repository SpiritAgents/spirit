import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  getDesktopWebHostRuntimeStatus,
  setDesktopWebHostRuntimeStatus,
} from "@spiritagent/sessions/host/web-host-state";

import { sameWebHostSnapshot } from "./snapshot-slices.js";
import { buildDesktopSnapshot, type BuildDesktopSnapshotInput } from "./snapshot.js";

function createSnapshotInput(): BuildDesktopSnapshotInput {
  const activeConversation = {
    revision: 1,
    messages: [{ id: 1, role: "assistant" as const, content: "hello", pending: true }],
    approvalLevel: "default" as const,
    pendingImagePaths: [],
    pendingMcpResources: [],
    isBusy: true,
  };
  const secondaryConversation = {
    revision: 1,
    messages: [{ id: 2, role: "assistant" as const, content: "pane 2", pending: false }],
    approvalLevel: "default" as const,
    pendingImagePaths: [],
    pendingMcpResources: [],
    isBusy: false,
  };

  return {
    sessionListRevision: 1,
    workspaceRoot: "/tmp/ws",
    availableWorkspaces: [{ path: "/tmp/ws", label: "ws" }],
    config: {
      schemaVersion: 1,
      providers: [
        {
          id: "prov-1",
          extensionId: "ext-1",
          provider: "demo",
          manualModels: [{ name: "m-1" }],
        },
      ],
      activeModel: { providerId: "prov-1", name: "m-1" },
      systemNotifications: true,
      recentWorkspaces: ["/tmp/ws"],
      workspaceBinding: "workspace",
      dreams: { enabled: false, debugMode: false },
      webHost: { enabled: false, host: "127.0.0.1", port: 7788, devices: [] },
      agents: {},
    } as unknown as BuildDesktopSnapshotInput["config"],
    git: {
      isRepository: true,
      hasChanges: false,
      branch: "main",
      branches: ["main"],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
      revision: 1,
      workLocation: "local",
    } as unknown as BuildDesktopSnapshotInput["git"],
    metadata: {
      rules: { discovered: 0, enabled: 0, entries: [] },
      skills: { discovered: 0, enabled: 0, entries: [] },
    } as unknown as BuildDesktopSnapshotInput["metadata"],
    extensionsList: [
      { id: "ext-1", name: "Ext 1", version: "1.0.0", enabled: true },
    ] as unknown as BuildDesktopSnapshotInput["extensionsList"],
    marketplaceSources: [
      { id: "official", name: "Official", url: "https://example.local" },
    ] as unknown as BuildDesktopSnapshotInput["marketplaceSources"],
    marketplaceCatalogs: {
      official: [{ id: "item-1", name: "Item 1" }],
    } as unknown as BuildDesktopSnapshotInput["marketplaceCatalogs"],
    marketplaceCatalogAll: [
      { id: "item-1", name: "Item 1" },
    ] as unknown as BuildDesktopSnapshotInput["marketplaceCatalogAll"],
    extensionCss: [],
    extensionSkills: [],
    dreamCollectorStatus: {
      status: "idle",
      updatedAt: 0,
    } as unknown as BuildDesktopSnapshotInput["dreamCollectorStatus"],
    runtimeReady: true,
    activeApiKeyConfigured: true,
    mcpStatus: {
      connectedCount: 0,
      totalCount: 0,
      servers: [],
    } as unknown as BuildDesktopSnapshotInput["mcpStatus"],
    mcpServers: [],
    hooksList: [],
    lsp: { servers: [] } as unknown as BuildDesktopSnapshotInput["lsp"],
    conversation: activeConversation,
    activeSession: {
      sessionId: "sess-active",
      displayName: "Active",
      kind: "stored",
      readOnly: false,
    },
    paneSessions: {
      "sess-active": {
        conversation: activeConversation,
        activeSession: {
          sessionId: "sess-active",
          displayName: "Active",
          kind: "stored",
          readOnly: false,
        },
        isForegroundActive: true,
      },
      "sess-secondary": {
        conversation: secondaryConversation,
        activeSession: {
          sessionId: "sess-secondary",
          displayName: "Secondary",
          kind: "stored",
          readOnly: false,
        },
        isForegroundActive: false,
      },
    },
    automationsList: [
      { id: "auto-1", title: "Daily", enabled: true },
    ] as unknown as BuildDesktopSnapshotInput["automationsList"],
  };
}

describe("buildDesktopSnapshot structural sharing and active pane deduplication", () => {
  test("preserves stable object references for unchanged slow slices across streaming ticks", () => {
    const input = createSnapshotInput();
    const first = buildDesktopSnapshot(input);
    const second = buildDesktopSnapshot({
      ...input,
      conversation: {
        ...input.conversation,
        revision: 2,
        messages: [{ id: 1, role: "assistant", content: "hello world", pending: true }],
      },
    });

    assert.equal(second.config, first.config);
    assert.equal(second.config.providers, first.config.providers);
    assert.equal(second.config.models, first.config.models);
    assert.equal(second.rulesList, first.rulesList);
    assert.equal(second.skillsList, first.skillsList);
    assert.equal(second.extensionsList, first.extensionsList);
    assert.equal(second.marketplaceSources, first.marketplaceSources);
    assert.equal(second.marketplaceCatalogs, first.marketplaceCatalogs);
    assert.equal(second.marketplaceCatalogAll, first.marketplaceCatalogAll);
    assert.equal(second.automationsList, first.automationsList);
    assert.equal(second.git, first.git);
    assert.equal(second.activeSession, first.activeSession);
    assert.equal(second.paneSessions, first.paneSessions);
  });

  test("omits active session from paneSessions to avoid duplicating foreground transcript", () => {
    const input = createSnapshotInput();
    const snapshot = buildDesktopSnapshot(input);
    assert.ok(snapshot.paneSessions);
    assert.equal("sess-active" in snapshot.paneSessions, false);
    assert.equal("sess-secondary" in snapshot.paneSessions, true);
  });

  test("preserves empty paneSessions sentinel when deduplicating leaves split-pane mode with unloaded panes", () => {
    const input = createSnapshotInput();
    const singleKeyInput: BuildDesktopSnapshotInput = {
      ...input,
      paneSessions: {
        "sess-active": input.paneSessions!["sess-active"]!,
      },
    };
    const first = buildDesktopSnapshot(singleKeyInput);
    const second = buildDesktopSnapshot(singleKeyInput);
    assert.ok(first.paneSessions);
    assert.deepEqual(first.paneSessions, {});
    assert.equal(second.paneSessions, first.paneSessions);
  });

  test("reflects live remoteControl runtime status transitions while keeping stable references when unchanged", () => {
    const previousStatus = getDesktopWebHostRuntimeStatus();
    const input = createSnapshotInput();
    input.config.webHost.enabled = true;
    try {
      setDesktopWebHostRuntimeStatus({ state: "stopped", host: "127.0.0.1", port: 7788 });
      const first = buildDesktopSnapshot(input);
      const second = buildDesktopSnapshot(input);
      assert.equal(first.remoteControl.status.state, "stopped");
      assert.equal(second.remoteControl, first.remoteControl);

      setDesktopWebHostRuntimeStatus({ state: "running", host: "127.0.0.1", port: 7788 });
      const third = buildDesktopSnapshot(input);
      assert.equal(third.remoteControl.status.state, "running");
      assert.notEqual(third.remoteControl, first.remoteControl);

      const fourth = buildDesktopSnapshot(input);
      assert.equal(fourth.remoteControl, third.remoteControl);
    } finally {
      setDesktopWebHostRuntimeStatus(previousStatus);
    }
  });

  test("in-place edits and provider revisions refresh cached slices without changing old snapshots", () => {
    const input = createSnapshotInput();
    const previous = buildDesktopSnapshot(input);
    input.config.systemNotifications = false;
    input.git.branch = "feature";
    const changed = buildDesktopSnapshot(input);
    assert.equal(changed.config.systemNotifications, false);
    assert.equal(previous.config.systemNotifications, true);
    assert.equal(changed.git.branch, "feature");
    assert.equal(previous.git.branch, "main");
    const next = buildDesktopSnapshot({ ...input, providerRevision: 1 });
    assert.notEqual(next.config, changed.config);
    assert.equal(next.config.providerRevision, 1);
    assert.equal(buildDesktopSnapshot({ ...input, providerRevision: 1 }).config, next.config);
  });

  test("remote control updates include pending pairing and individual device changes", () => {
    const base = {
      ...buildDesktopSnapshot(createSnapshotInput()).remoteControl,
      pendingPairing: {
        id: "pair-1",
        origin: "http://127.0.0.1:7788",
        ownerClientId: "desktop-1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      devices: [
        {
          id: "dev-1",
          name: "Workstation",
          createdAt: "2026-01-01T00:00:00.000Z",
          status: "online" as const,
        },
      ],
    };
    assert.ok(
      sameWebHostSnapshot(base, {
        ...base,
        pendingPairing: { ...base.pendingPairing },
        devices: base.devices.map((device) => ({ ...device })),
      }),
    );
    assert.equal(
      sameWebHostSnapshot(base, { ...base, config: { ...base.config, port: 4000 } }),
      false,
    );
    assert.equal(sameWebHostSnapshot(base, { ...base, pendingPairing: undefined }), false);
    assert.equal(
      sameWebHostSnapshot(base, {
        ...base,
        pendingPairing: { ...base.pendingPairing, id: "pair-2" },
      }),
      false,
    );
    assert.equal(sameWebHostSnapshot(base, { ...base, devices: [] }), false);
    assert.equal(
      sameWebHostSnapshot(base, { ...base, devices: [{ ...base.devices[0]!, status: "offline" }] }),
      false,
    );
  });
});
