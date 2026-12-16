/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  desktopComposerChipSurfaceClass,
  desktopFloatingComposerChipSurfaceClass,
} from "../chrome.js";
import { ModelPickerLabelsProvider, type ModelPickerLabels } from "../model-picker/labels.js";
import { ModelPickerRuntimeProvider, type ModelPickerRuntime } from "../model-picker/runtime.js";
import { TooltipProvider } from "../tooltip.js";
import { ComposerAddContextMenu } from "./composer-add-context-menu.js";
import { ComposerSurface } from "./composer-surface.js";
import { ComposerLabelsProvider, type ComposerLabels } from "./labels.js";

const TEST_COMPOSER_LABELS: ComposerLabels = {
  send: "Send",
  abort: "Stop",
  enqueueWhileBusy: "Queue",
  sendEnterKeyAriaLabel: "Enter",
  loopChip: "Loop",
  planChip: "Plan",
  workspacePlanChip: "Plan",
  askChip: "Ask",
  addContext: "Add Context",
  files: "Files",
  mentions: "Mentions",
  commands: "Commands",
  viewLargeImage: "View Large Image",
  removeAttachment: (name) => `Remove ${name}`,
  closeImagePreview: "Close Image Preview",
  copyImage: "Copy Image",
  imageCopied: "Image Copied",
  downloadImage: "Download Image",
};

const TEST_MODEL_PICKER_LABELS: ModelPickerLabels = {
  selectModel: "Select Model",
  searchModels: "Search Models",
  noMatches: "No matches",
  noModelsAvailable: "No models available",
  thinking: "Thinking",
  thinkingRequiredForEffort: "Required",
  effort: "Effort",
  mode: "Mode",
  modeValue: (mode) => mode,
  serviceTier: "Service Tier",
  serviceTierValue: (tier) => tier,
  serviceTierInputLimit: ({ tierLabel, tokensLabel }) => `${tierLabel} ${tokensLabel}`,
  knobOutOfRange: "Out of range",
  unknownCapabilities: "Unknown Capabilities",
  modelUnavailableHint: "Model unavailable",
  capability: (cap) => cap,
  detailContext: "Context",
  detailMaxOutput: "Max Output",
  detailBaseModel: "Base Model",
  detailInputModalities: "Input Modalities",
  detailOutputModalities: "Output Modalities",
  detailSamplingParameters: "Sampling Parameters",
  detailReasoningField: "Reasoning Field",
  detailInput: "Input",
  detailOutput: "Output",
  detailCachedInput: "Cached Input",
  detailImage: "Image",
  detailRequest: "Request",
  detailVideo: "Video",
  detailArchitecture: "Architecture",
  detailTokenizer: "Tokenizer",
  detailInstructType: "Instruct Type",
  detailQuantization: "Quantization",
  detailRegions: "Regions",
  detailTokenRate: "Token Rate",
  detailRequestRate: "Request Rate",
  detailBurstRatio: "Burst Ratio",
  detailFeatures: "Features",
  detailPerMinute: "Per Minute",
  detailAdditionalPricing: "Additional Pricing",
  detailDataPolicy: "Data Policy",
  detailAudioSupport: "Audio Support",
  detailDataPolicyStandard: "Standard",
  detailDataPolicyContributor: "Contributor",
  detailAudioSupportPartial: "Partial",
  detailPricingInput: (v) => v,
  detailPricingOutput: (v) => v,
  detailPricingImage: (v) => v,
  detailPricingRequest: (v) => v,
  detailPricingImageMegapixel: (v) => v,
  detailPricingExample: (v, d) => `${v} ${d}`,
  detailVideoPerSecond: (v) => v,
  detailVideoResolutionWithAudio: (r) => r,
};

const TEST_MODEL_PICKER_RUNTIME: ModelPickerRuntime = {
  resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) => catalogDisplayName ?? modelId,
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.PointerEvent === "undefined") {
    globalThis.PointerEvent = MouseEvent as unknown as typeof PointerEvent;
  }
});

describe("Composer keyboard and placeholder behavior", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderTree(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("restores trigger focus on Escape in ComposerAddContextMenu, but skips restoring when an action moves focus", async () => {
    const focusTarget = document.createElement("button");
    focusTarget.type = "button";
    document.body.appendChild(focusTarget);

    try {
      const onInsertMention = vi.fn(() => {
        focusTarget.focus();
      });
      const container = renderTree(
        <TooltipProvider>
          <ComposerLabelsProvider value={TEST_COMPOSER_LABELS}>
            <ComposerAddContextMenu
              canPickLocalFile
              onPickLocalFile={() => {}}
              onInsertMention={onInsertMention}
              onInsertCommand={() => {}}
            />
          </ComposerLabelsProvider>
        </TooltipProvider>,
      );

      const trigger = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Add Context"]',
      )!;
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });

      const menuContent = document.body.querySelector<HTMLElement>(
        '[data-slot="dropdown-menu-content"]',
      );
      expect(menuContent).not.toBeNull();

      act(() => {
        menuContent?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.activeElement).toBe(trigger);

      // Re-open and select Mentions: focus moved into target should not be yanked back to trigger.
      act(() => {
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const items = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const mentionsItem = items.find((item) => item.textContent?.includes("Mentions"));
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

  it("blocks Alt+Enter and IME keyCode 229 submission and constrains multiline placeholder with start-3 and end-3", () => {
    const onSubmit = vi.fn();
    const container = renderTree(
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
                agentMode="agent"
                loopEnabled={false}
                canSend
                busy={false}
                onSubmit={onSubmit}
                onModelSelect={() => {}}
                onModelEffortSelect={() => {}}
                onAgentModeChange={() => {}}
              />
            </ComposerLabelsProvider>
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );

    const placeholderEl = Array.from(container.querySelectorAll("span")).find(
      (span) => span.textContent === "Ask a detailed question",
    );
    expect(placeholderEl).toBeDefined();
    expect(placeholderEl?.className).toContain("start-3");
    expect(placeholderEl?.className).toContain("end-3");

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

  it("keeps resting border on ComposerSurface without hover/focus highlight while preserving drag-over highlight and pill hover", () => {
    const container = renderTree(
      <TooltipProvider>
        <ModelPickerRuntimeProvider value={TEST_MODEL_PICKER_RUNTIME}>
          <ModelPickerLabelsProvider value={TEST_MODEL_PICKER_LABELS}>
            <ComposerLabelsProvider value={TEST_COMPOSER_LABELS}>
              <ComposerSurface
                segments={[]}
                onSegmentsChange={() => {}}
                localFileAttachments={[]}
                placeholder="Type a message"
                models={[]}
                activeModel={{ providerId: "", name: "" }}
                agentMode="agent"
                loopEnabled={false}
                canSend={false}
                busy={false}
                onSubmit={() => {}}
                onModelSelect={() => {}}
                onModelEffortSelect={() => {}}
                onAgentModeChange={() => {}}
                onDragOver={(event) => {
                  event.preventDefault();
                }}
              />
            </ComposerLabelsProvider>
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );

    const surface = container.querySelector<HTMLElement>(
      '[data-spirit-surface="composer-surface"]',
    );
    expect(surface).not.toBeNull();
    expect(surface!.className).toContain("border-composer-edge");
    expect(surface!.className).not.toContain("hover:border-composer-edge-hover");
    expect(surface!.className).not.toContain("focus-within:border-composer-edge-hover");
    expect(surface!.className).not.toContain("border-ring/40");

    act(() => {
      surface!.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    });
    expect(surface!.className).toContain("border-ring/40");
    expect(surface!.className).toContain("dark:border-white/12");

    act(() => {
      surface!.dispatchEvent(new Event("dragleave", { bubbles: true }));
    });
    expect(surface!.className).toContain("border-composer-edge");
    expect(surface!.className).not.toContain("border-ring/40");

    expect(desktopComposerChipSurfaceClass(false)).toContain("hover:border-composer-edge-hover");
    expect(desktopFloatingComposerChipSurfaceClass(true)).toContain(
      "hover:border-composer-edge-hover",
    );
  });
});
