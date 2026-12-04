/** @vitest-environment jsdom */

import "./setup";

import { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";

import {
  ComposerSurface,
  emptySegments,
  type DesktopAgentMode,
  type ModelPickerModelProfile,
  type RichSegment,
} from "@spiritagent/ui/composer";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useComposerController } from "@/hooks/useComposerController";
import type { useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@/types";
import { UiTestProviders } from "./ui-test-providers";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;

const model: ModelPickerModelProfile = {
  name: "Reasoning Model",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Reasoning Model" },
  supportedReasoningEfforts: ["low", "high"],
};

const identityT = ((key: string) => key) as unknown as TFunction;
const primeWorkspaceFileReferenceIndex = async () => {};
const getWorkspaceFileReferenceIndex = async () => ({
  workspaceRoot: "/workspace",
  ready: true,
  files: ["README.md"],
  truncated: false,
});
const listWorkspaceFiles = async () => ({
  workspaceRoot: "/workspace",
  files: [],
  truncated: false,
});
const workspaceFileSuggestions = async () => ({
  workspaceRoot: "/workspace",
  query: "",
  files: ["README.md"],
  truncated: false,
});

let selectionRect = new DOMRect();

function ComposerControllerHarness({
  initialSegments = emptySegments(),
  initialCursor = 0,
  onSaveSettingsPatch,
}: {
  initialSegments?: RichSegment[];
  initialCursor?: number;
  onSaveSettingsPatch: (patch: { agentMode?: DesktopAgentMode }) => void;
}) {
  const [segments, setSegments] = useState<RichSegment[]>(initialSegments);
  const [agentMode, setAgentMode] = useState<DesktopAgentMode>("agent");
  const [agentModeChipDismissed, setAgentModeChipDismissed] = useState(false);

  const runtime = {
    settings: {
      agentMode,
      activeModel: model.ref,
      theme: "system",
      uiLocale: "en",
      approvalLevel: "default",
    },
    composerSegments: segments,
    setComposerSegments: setSegments,
    composerLocalFileAttachments: [],
    setComposerLocalFileAttachments: () => {},
    agentModeChipDismissed,
    setAgentModeChipDismissed,
    busyAction: null,
    saveSettingsPatch: async (patch: { agentMode?: DesktopAgentMode }) => {
      onSaveSettingsPatch(patch);
      if (patch.agentMode) {
        setAgentMode(patch.agentMode);
      }
    },
    setLoopEnabled: async () => {},
    submitApproval: async () => {},
    primeWorkspaceFileReferenceIndex,
    getWorkspaceFileReferenceIndex,
    listWorkspaceFiles,
    workspaceFileSuggestions,
    skills: [],
    tasks: [],
    sessions: [],
    hostKind: "electron",
  } as unknown as DesktopRuntime;

  const snapshot = {
    activeSession: { sessionId: "session-1" },
    workspaceRoot: "/workspace",
    conversation: {
      messages: [],
      isBusy: false,
      loopEnabled: false,
      pendingToolApproval: null,
    },
    config: {
      activeModel: model.ref,
      agentMode,
      models: [],
    },
    skills: [],
  } as unknown as DesktopSnapshot;

  const controller = useComposerController({
    runtime,
    snapshot,
    t: identityT,
    isEmptySession: true,
    activeSessionReadOnly: false,
    compactionDemoActive: false,
    longConversationListDemoActive: false,
    approvalPreviewDemoActive: false,
    toolCardPreviewDemoActive: false,
    subagentViewActive: false,
    pendingApproval: null,
    pendingQuestions: null,
    conversationInterruptible: false,
    handleNewThread: () => {},
    setActiveSurface: () => {},
    setLastNonSettingsSurface: () => {},
  });

  if (initialCursor > 0 && controller.composerCursorCodeUnits === 0) {
    controller.setComposerCursorCodeUnits(initialCursor);
  }

  return (
    <TooltipProvider>
      <UiTestProviders>
        <div>
          <button type="button">Before Composer</button>
          <span data-testid="agent-mode">{agentMode}</span>
          <ComposerSurface
            segments={controller.composerSegments}
            onSegmentsChange={controller.setComposerSegments}
            localFileAttachments={[]}
            placeholder="Message"
            models={[model]}
            activeModel={model.ref}
            agentMode={agentMode}
            loopEnabled={false}
            canSend={false}
            busy={false}
            richInputRef={controller.composerRichInputRef}
            onSubmit={() => {}}
            onModelSelect={() => {}}
            onModelEffortSelect={() => {}}
            onAgentModeChange={controller.handleComposerAgentModeChange}
            onKeyDown={controller.handleComposerKeyDown}
            onSelectionChange={(selectionStart) => {
              if (selectionStart !== null) {
                controller.setComposerCursorCodeUnits(selectionStart);
              }
            }}
          />
        </div>
      </UiTestProviders>
    </TooltipProvider>
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  selectionRect = new DOMRect();
  Object.defineProperties(Range.prototype, {
    getBoundingClientRect: { configurable: true, value: () => selectionRect },
    getClientRects: {
      configurable: true,
      value: () => ({ length: 0, item: () => null }) as unknown as DOMRectList,
    },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("Shift+Tab in the composer is not prevented and does not cycle agentMode", async () => {
  const onSaveSettingsPatch = vi.fn();
  render(<ComposerControllerHarness onSaveSettingsPatch={onSaveSettingsPatch} />);
  await flush();

  const textbox = screen.getByRole("textbox", { name: "Message" });
  textbox.focus();

  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textbox.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(false);
  expect(onSaveSettingsPatch).not.toHaveBeenCalled();
  expect(screen.getByTestId("agent-mode").textContent).toBe("agent");
});

test("Shift+Tab is not swallowed while slash suggestions are open, whereas plain Tab still applies", async () => {
  const onSaveSettingsPatch = vi.fn();
  render(
    <ComposerControllerHarness
      initialSegments={[{ kind: "text", value: "/pl" }]}
      initialCursor={3}
      onSaveSettingsPatch={onSaveSettingsPatch}
    />,
  );
  await flush();

  const textbox = screen.getByRole("textbox", { name: "Message" });
  textbox.focus();

  const shiftTab = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textbox.dispatchEvent(shiftTab);
  });

  expect(shiftTab.defaultPrevented).toBe(false);
  expect(onSaveSettingsPatch).not.toHaveBeenCalled();
  expect(screen.getByTestId("agent-mode").textContent).toBe("agent");

  const plainTab = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textbox.dispatchEvent(plainTab);
  });

  expect(plainTab.defaultPrevented).toBe(true);
  expect(onSaveSettingsPatch).toHaveBeenCalledWith({ agentMode: "plan" });
  expect(screen.getByTestId("agent-mode").textContent).toBe("plan");
});

test("Shift+Tab is not swallowed while @ file suggestions are open, whereas plain Tab still applies", async () => {
  const onSaveSettingsPatch = vi.fn();
  render(
    <ComposerControllerHarness
      initialSegments={[{ kind: "text", value: "@READ" }]}
      initialCursor={5}
      onSaveSettingsPatch={onSaveSettingsPatch}
    />,
  );
  await flush();

  const textbox = screen.getByRole("textbox", { name: "Message" });
  textbox.focus();

  const shiftTab = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textbox.dispatchEvent(shiftTab);
  });

  expect(shiftTab.defaultPrevented).toBe(false);
  expect(onSaveSettingsPatch).not.toHaveBeenCalled();

  const plainTab = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: false,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textbox.dispatchEvent(plainTab);
  });

  expect(plainTab.defaultPrevented).toBe(true);
});
