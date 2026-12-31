/** @vitest-environment jsdom */

import "./setup";

import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";

import { ComposerSurface, emptySegments, type RichSegment } from "@spiritagent/ui/composer";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { useComposerController } from "@/hooks/useComposerController";
import i18n from "@/lib/i18n";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const model: ModelPickerModelProfile = {
  name: "Reasoning Model",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Reasoning Model" },
  profile: {
    effort: { values: ["low", "high"] },
  },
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
  prediction,
  sendMessage,
}: {
  initialSegments?: RichSegment[];
  initialCursor?: number;
  prediction?: string;
  sendMessage?: DesktopRuntime["sendMessage"];
}) {
  const [segments, setSegments] = useState<RichSegment[]>(initialSegments);

  const runtime = {
    settings: {
      activeModel: model.ref,
      theme: "system",
      uiLocale: "en-US",
      approvalLevel: "default",
    },
    composerSegments: segments,
    setComposerSegments: setSegments,
    composerLocalFileAttachments: [],
    setComposerLocalFileAttachments: () => {},
    busyAction: null,
    sendMessage,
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
      pendingToolApproval: null,
    },
    config: {
      activeModel: model.ref,
      models: [],
    },
    skillsList: [{ id: "review", name: "review", enabled: true, description: "Review changes" }],
    extensionSkills: [
      { id: "ext:github-review", name: "github-review", description: "Check changes" },
    ],
  } as unknown as DesktopSnapshot;

  const controller = useComposerController({
    runtime,
    snapshot,
    t: identityT,
    isEmptySession: true,
    compactionDemoActive: false,
    longConversationListDemoActive: false,
    approvalPreviewDemoActive: false,
    toolCardPreviewDemoActive: false,
    subagentViewActive: false,
    pendingApproval: undefined,
    pendingQuestions: null,
    conversationInterruptible: false,
    handleNewThread: () => {},
  });

  if (initialCursor > 0 && controller.composerCursorCodeUnits === 0) {
    controller.setComposerCursorCodeUnits(initialCursor);
  }

  return (
    <TooltipProvider>
      <UiTestProviders>
        <div>
          <button type="button">Before Composer</button>
          <ComposerSurface
            prediction={
              prediction
                ? { suggestion: prediction, acceptLabel: "Accept Prediction", onDismiss: vi.fn() }
                : undefined
            }
            segments={controller.composerSegments}
            onSegmentsChange={controller.setComposerSegments}
            localFileAttachments={[]}
            placeholder="Message"
            models={[model]}
            activeModel={model.ref}
            canSend={Boolean(sendMessage)}
            busy={false}
            richInputRef={controller.composerRichInputRef}
            onSubmit={controller.submitComposerMessage}
            onModelSelect={() => {}}
            onModelEffortSelect={() => {}}
            showAddContextButton
            onInsertActionTrigger={controller.insertActionTrigger}
            suggestionMenu={controller.suggestionMenu}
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
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("Add Context opens Actions with separate command and skill groups and returns focus to the editor", async () => {
  render(<ComposerControllerHarness />);
  await flush();
  const editor = screen.getByRole("textbox");
  const trigger = screen.getByRole("button", { name: i18n.t("composer.addContext") });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const name = i18n.t("common.actions");
  fireEvent.click(await screen.findByRole("menuitem", { name }));
  const list = await screen.findByRole("listbox", { name });
  expect(editor.getAttribute("aria-controls")).toBe(list.id);
  expect(editor.textContent).toBe("/");
  expect(document.activeElement).toBe(editor);
  const commands = within(list).getByRole("group", { name: i18n.t("composer.commandGroup") });
  const skills = within(list).getByRole("group", { name: i18n.t("settings.skills") });
  within(commands).getByRole("option", { name: /Compact/ });
  within(commands).getByRole("option", { name: /^Export Session/ });
  within(skills).getByRole("option", { name: /^Review/ });
  fireEvent.click(within(skills).getByRole("option", { name: /^GitHub Review/ }));
  await within(editor).findByText("GitHub Review");
});

async function acceptPrediction(prediction: string, sendMessage?: DesktopRuntime["sendMessage"]) {
  render(<ComposerControllerHarness prediction={prediction} sendMessage={sendMessage} />);
  const editor = screen.getByRole("textbox");
  await act(async () => editor.focus());
  fireEvent.keyDown(editor, { key: "ArrowRight" });
  await flush();
  expect(editor.textContent).toBe(prediction);
  return editor;
}

test.each([
  { query: "/review", menu: "common.actions", option: /^Review/, chip: "Review" },
  { query: "@READ", menu: "composer.mentions", option: /README\.md/, chip: "README.md" },
] as const)(
  "moving the caret to $query in an accepted prediction lets the user insert a chip",
  async ({ query, menu, option, chip }) => {
    const editor = await acceptPrediction(`${query} before merging`);
    expect(screen.queryByRole("listbox")).toBeNull();

    await act(async () => {
      const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()!;
      document.getSelection()!.collapse(text, query.length);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const list = await screen.findByRole("listbox", { name: i18n.t(menu) });
    fireEvent.click(await within(list).findByRole("option", { name: option }));
    await within(editor).findByText(chip);
    expect(editor.textContent).toContain(" before merging");
  },
);

test.each([
  { key: "Escape", expected: { text: "/export-session", literal: true } },
  { key: "Tab", expected: { text: "/export-session " } },
])(
  "$key on a predicted command determines whether it submits as text or an action",
  async ({ key, expected }) => {
    const sendMessage = vi.fn(async () => true);
    const editor = await acceptPrediction("/export-session", sendMessage);
    await screen.findByRole("option", { name: /^Export Session/ });
    fireEvent.keyDown(editor, { key });
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(expected);
  },
);

test("Shift+Tab is not swallowed while slash suggestions are open, whereas plain Tab still applies", async () => {
  render(
    <ComposerControllerHarness
      initialSegments={[{ kind: "text", value: "/co" }]}
      initialCursor={3}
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
  expect(textbox.textContent).toBe("/co");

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
  expect(textbox.textContent).toContain("Compact");
});

test("Shift+Tab is not swallowed while @ file suggestions are open, whereas plain Tab still applies", async () => {
  render(
    <ComposerControllerHarness
      initialSegments={[{ kind: "text", value: "@READ" }]}
      initialCursor={5}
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

test("Escape returns from the threads list and keeps the editor ready for a query", async () => {
  render(
    <ComposerControllerHarness
      initialSegments={[{ kind: "text", value: "@" }]}
      initialCursor={1}
    />,
  );
  await flush();
  const editor = screen.getByRole("textbox");
  await act(async () => {
    editor.focus();
  });
  const count = screen.getAllByRole("option").length;
  fireEvent.keyDown(editor, { key: "ArrowUp" });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(screen.getAllByRole("option")).toHaveLength(count);
  expect(document.activeElement).toBe(editor);
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(editor);
});
