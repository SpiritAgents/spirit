import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { buildBoundComposerSurfaceProps } from "../../src/components/conversation/bound-composer-surface.tsx";

function createFixtures(overrides = {}) {
  const calls = [];
  const activeA = { providerId: "prov-a", name: "model-a" };
  const modelB = { providerId: "prov-b", name: "model-b" };

  const runtime = {
    hostKind: "electron",
    pickerModels: [],
    pickerProviders: [],
    pickerProviderCatalog: {},
    settings: { activeModel: activeA, agentMode: "build" },
    agentModeChipDismissed: false,
    setAgentModeChipDismissed: (v) => calls.push(["dismiss", v]),
    abortConversation: async (opts) => {
      calls.push(["abort", opts]);
    },
    switchPaneModel: async (sessionId, ref) => {
      calls.push(["switchPaneModel", sessionId, ref]);
    },
    setActiveModel: (ref) => {
      calls.push(["setActiveModel", ref]);
    },
    setModelEffort: async (ref, effort) => {
      calls.push(["setModelEffort", ref, effort]);
      return overrides.effortOk ?? true;
    },
    setModelMode: async (ref, mode) => {
      calls.push(["setModelMode", ref, mode]);
      return overrides.modeOk ?? true;
    },
    setModelThinkingEnabled: () => {},
    setModelServiceTier: () => {},
    setLoopEnabled: async (enabled, sessionId) => {
      calls.push(["setLoopEnabled", enabled, sessionId]);
    },
    saveLocalImageAs: async () => {},
    ...overrides.runtime,
  };

  const dock = {
    composerSegments: [],
    onComposerSegmentsChange: () => {},
    onSubmitComposerMessage: () => {},
    composerBrowserElementAttachments: [],
    onComposerBrowserElementAttachmentsChange: () => {},
    composerPlaceholder: "Type a message",
    composerAgentModeChipPlaceholder: undefined,
    composerLocalFileAttachments: [],
    onComposerAgentModeChange: () => {},
    onComposerKeyDown: () => {},
    onComposerCursorCodeUnitsChange: (offset) => calls.push(["cursor", offset]),
    composerCanSend: true,
    composerHasPayload: true,
    conversationInterruptible: true,
    composerBusy: false,
    onPickLocalFileFromPalette: () => {},
    onInsertMentionTrigger: () => {},
    onInsertCommandTriggerFromPalette: () => {},
    onRemoveLocalFileAttachment: () => {},
    onComposerPaste: () => {},
    onComposerDragOver: () => {},
    onComposerDrop: () => {},
  };

  return { calls, activeA, modelB, runtime, dock };
}

describe("buildBoundComposerSurfaceProps", () => {
  test("routes abort and model switching to isolated pane session when enabled", async () => {
    const { calls, modelB, runtime, dock } = createFixtures();
    const props = buildBoundComposerSurfaceProps({
      runtime,
      snapshot: {
        config: { activeModel: { providerId: "prov-a", name: "model-a" } },
        conversation: { lastInputTokens: 420, loopEnabled: true },
      },
      dock,
      paneSessionId: "sess-pane-2",
      useIsolatedPaneWorkspace: true,
      activeSessionReadOnly: false,
      useTranslucency: true,
      richInputRef: { current: null },
      layoutMode: "adaptive-pill",
      surfaceAppearance: "floating-frosted",
    });

    assert.equal(props.loopEnabled, true);
    assert.equal(props.lastInputTokens, 420);
    assert.equal(props.canPickLocalFile, true);
    assert.equal(props.layoutMode, "adaptive-pill");
    assert.equal(props.surfaceAppearance, "floating-frosted");

    props.onAbort();
    props.onModelSelect(modelB);
    props.onModelEffortSelect(modelB, "high");
    props.onModelModeSelect(modelB, "fast");
    props.onLoopEnabledChange(false);
    props.onSelectionChange(null);
    props.onSelectionChange(7);

    await Promise.resolve();

    assert.deepEqual(calls, [
      ["abort", { sessionId: "sess-pane-2" }],
      ["switchPaneModel", "sess-pane-2", modelB],
      ["setModelEffort", modelB, "high"],
      ["setModelMode", modelB, "fast"],
      ["setLoopEnabled", false, "sess-pane-2"],
      ["cursor", 7],
      ["switchPaneModel", "sess-pane-2", modelB],
      ["switchPaneModel", "sess-pane-2", modelB],
    ]);
  });

  test("falls back to global runtime switching and skips switching when unchanged or rejected", async () => {
    const { calls, activeA, modelB, runtime, dock } = createFixtures({
      effortOk: false,
      runtime: { hostKind: "web" },
    });
    const props = buildBoundComposerSurfaceProps({
      runtime,
      snapshot: null,
      dock,
      paneSessionId: "sess-1",
      useIsolatedPaneWorkspace: false,
      activeSessionReadOnly: true,
      useTranslucency: false,
      richInputRef: { current: null },
    });

    assert.equal(props.canPickLocalFile, false);
    assert.equal(props.readOnly, true);
    assert.equal(props.loopEnabled, false);
    assert.deepEqual(props.activeModel, activeA);

    props.onAbort();
    props.onModelSelect(modelB);
    props.onModelEffortSelect(modelB, "medium"); // effortOk=false -> no switch
    props.onModelModeSelect(activeA, "standard"); // same as active -> no switch
    props.onLoopEnabledChange(true);

    await Promise.resolve();

    assert.deepEqual(calls, [
      ["abort", undefined],
      ["setActiveModel", modelB],
      ["setModelEffort", modelB, "medium"],
      ["setModelMode", activeA, "standard"],
      ["setLoopEnabled", true, undefined],
    ]);
  });
});
