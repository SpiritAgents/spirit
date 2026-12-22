/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { ModelPickerLabelsProvider, buildModelPickerLabels } from "../model-picker/labels.js";
import { ModelPickerRuntimeProvider, type ModelPickerRuntime } from "../model-picker/runtime.js";
import { TooltipProvider } from "../tooltip.js";
import { ComposerAddContextMenu } from "./composer-add-context-menu.js";
import { ComposerSurface } from "./composer-surface.js";
import { ComposerLabelsProvider, buildComposerLabels } from "./labels.js";

const TEST_COMPOSER_LABELS = buildComposerLabels((key) => key);
const TEST_MODEL_PICKER_LABELS = buildModelPickerLabels((key) => key);

const TEST_MODEL_PICKER_RUNTIME: ModelPickerRuntime = {
  resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) => catalogDisplayName ?? modelId,
};

describe("Composer keyboard behavior", () => {
  it("restores trigger focus on Escape in ComposerAddContextMenu, but skips restoring when an action moves focus", async () => {
    const focusTarget = document.createElement("button");
    focusTarget.type = "button";
    document.body.appendChild(focusTarget);

    try {
      const onInsertMention = vi.fn(() => {
        // jsdom allows focus inside an inert subtree. Browsers ignore it.
        if (!focusTarget.closest("[inert]")) focusTarget.focus();
      });
      const container = render(
        <TooltipProvider>
          <ComposerLabelsProvider value={TEST_COMPOSER_LABELS}>
            <ComposerAddContextMenu
              canPickLocalFile
              onPickLocalFile={() => {}}
              onInsertMention={onInsertMention}
              onInsertAction={() => {}}
            />
          </ComposerLabelsProvider>
        </TooltipProvider>,
      );

      const trigger = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${TEST_COMPOSER_LABELS.addContext}"]`,
      )!;
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });

      const menuContent = document.body.querySelector<HTMLElement>('[role="menu"]');
      expect(menuContent).not.toBeNull();

      act(() => {
        menuContent?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.activeElement).toBe(trigger);

      act(() => {
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      const items = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const mentionsItem = items.find((item) => item.textContent === TEST_COMPOSER_LABELS.mentions);
      expect(mentionsItem).toBeDefined();

      act(() => {
        mentionsItem?.click();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(onInsertMention).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(focusTarget);
    } finally {
      focusTarget.remove();
    }
  });

  it("submits on Enter while protecting Alt+Enter and IME composition", () => {
    const onSubmit = vi.fn();
    const container = render(
      <TooltipProvider>
        <ModelPickerRuntimeProvider value={TEST_MODEL_PICKER_RUNTIME}>
          <ModelPickerLabelsProvider value={TEST_MODEL_PICKER_LABELS}>
            <ComposerLabelsProvider value={TEST_COMPOSER_LABELS}>
              <ComposerSurface
                segments={[]}
                onSegmentsChange={() => {}}
                localFileAttachments={[]}
                placeholder="Ask a detailed question"
                models={[]}
                activeModel={{ providerId: "", name: "" }}
                canSend
                busy={false}
                onSubmit={onSubmit}
                onModelSelect={() => {}}
                onModelEffortSelect={() => {}}
              />
            </ComposerLabelsProvider>
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );

    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    expect(editor).not.toBeNull();

    act(() => {
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }),
      );
    });
    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      const imeEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
      Object.defineProperty(imeEvent, "keyCode", { value: 229 });
      editor.dispatchEvent(imeEvent);
    });
    expect(onSubmit).not.toHaveBeenCalled();

    act(() => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
