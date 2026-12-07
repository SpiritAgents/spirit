/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ComposerLabelsProvider, ComposerSurface } from "@spiritagent/ui/composer";
import {
  ModelPickerLabelsProvider,
  ModelPickerRuntimeProvider,
  type ModelPickerModelProfile,
} from "@spiritagent/ui/model-picker";

import { TooltipProvider } from "@/components/ui/tooltip";
import { desktopModelPickerRuntime } from "@/lib/model-picker-runtime";
import { desktopComposerLabels, desktopModelPickerLabels } from "@/lib/ui-labels";
import i18n from "@/lib/i18n";

const model: ModelPickerModelProfile = {
  name: "Reasoning Model",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Reasoning Model" },
  supportedReasoningEfforts: ["low", "high"],
};

const originalHitTest = document.elementFromPoint;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

function Fixture({
  lng = "en-US",
  canPickLocalFile = true,
  onInsertWorkspaceFileReferenceTrigger = () => {},
  onPickLocalFile = () => {},
  onInsertSkillTrigger = () => {},
}: {
  lng?: "en-US" | "zh-Hans-CN";
  canPickLocalFile?: boolean;
  onInsertWorkspaceFileReferenceTrigger?: () => void;
  onPickLocalFile?: () => void;
  onInsertSkillTrigger?: () => void;
}) {
  const t = i18n.getFixedT(lng);
  return (
    <TooltipProvider>
      <ModelPickerRuntimeProvider value={desktopModelPickerRuntime}>
        <ModelPickerLabelsProvider value={desktopModelPickerLabels(t)}>
          <ComposerLabelsProvider value={desktopComposerLabels(t)}>
            <ComposerSurface
              segments={[]}
              onSegmentsChange={() => {}}
              localFileAttachments={[]}
              placeholder="Message"
              models={[model]}
              activeModel={model.ref}
              agentMode="agent"
              loopEnabled={false}
              canSend
              busy={false}
              showAddContextButton
              canPickLocalFile={canPickLocalFile}
              onInsertWorkspaceFileReferenceTrigger={onInsertWorkspaceFileReferenceTrigger}
              onPickLocalFile={onPickLocalFile}
              onInsertSkillTrigger={onInsertSkillTrigger}
              onSubmit={() => {}}
              onModelSelect={() => {}}
              onModelEffortSelect={() => {}}
              onAgentModeChange={() => {}}
            />
          </ComposerLabelsProvider>
        </ModelPickerLabelsProvider>
      </ModelPickerRuntimeProvider>
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? "mouse";
      }
    },
  );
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
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.elementFromPoint = originalHitTest;
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

test("Add Context button exposes localized aria-label, tooltip, and menu items in English", async () => {
  const onInsertWorkspaceFileReferenceTrigger = vi.fn();
  render(
    <Fixture
      lng="en-US"
      onInsertWorkspaceFileReferenceTrigger={onInsertWorkspaceFileReferenceTrigger}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Add Context" });
  document.elementFromPoint = vi.fn(() => trigger);

  fireEvent.pointerMove(trigger, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(trigger, { pointerType: "mouse", clientX: 20, clientY: 20 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });

  expect(screen.getByRole("tooltip").textContent).toBe("Add Context");

  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });

  expect(screen.getByRole("menuitem", { name: "Reference Workspace File" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Select Local File" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /Slash Command/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("menuitem", { name: "Reference Workspace File" }));
  expect(onInsertWorkspaceFileReferenceTrigger).toHaveBeenCalledTimes(1);
});

test("Add Context button uses 附加上下文 in zh-Hans-CN", async () => {
  render(<Fixture lng="zh-Hans-CN" />);
  const trigger = screen.getByRole("button", { name: "附加上下文" });
  document.elementFromPoint = vi.fn(() => trigger);

  fireEvent.pointerMove(trigger, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(trigger, { pointerType: "mouse", clientX: 20, clientY: 20 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });

  expect(screen.getByRole("tooltip").textContent).toBe("附加上下文");
});
