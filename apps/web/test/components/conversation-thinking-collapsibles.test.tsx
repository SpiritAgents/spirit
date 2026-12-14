/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import {
  AssistantCompactionCollapsible,
  AssistantThinkingCollapsible,
} from "@/components/conversation/conversation-thinking-collapsibles";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

const noopPreview = async () => null;

function assistantMessage(
  overrides: Partial<ConversationMessageSnapshot> = {},
): ConversationMessageSnapshot {
  return {
    id: 1,
    role: "assistant",
    content: "",
    pending: false,
    ...overrides,
  } as ConversationMessageSnapshot;
}

test("AssistantThinkingCollapsible renders a non-interactive header with no button or chevron during generic pending status", () => {
  const rendered = render(
    <AppearanceProvider>
      <AssistantThinkingCollapsible
        message={assistantMessage({ pending: true, aux: { thinking: "Thinking…" } })}
        reasoningLive
        collapseDuringToolPreview={false}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  expect(rendered.getByText("Thinking")).toBeTruthy();
  expect(rendered.queryByRole("button")).toBeNull();
  expect(rendered.container.querySelector("svg")).toBeNull();
});

test("AssistantThinkingCollapsible keeps auto-expanded live reasoning out of the button Tab order", () => {
  const rendered = render(
    <AppearanceProvider>
      <AssistantThinkingCollapsible
        message={assistantMessage({ pending: true, aux: { thinking: "Inspecting module graph" } })}
        reasoningLive
        collapseDuringToolPreview={false}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  expect(rendered.getByText("Thinking")).toBeTruthy();
  const content = rendered.container.querySelector('[data-slot="animated-collapse-content"]');
  expect(content?.getAttribute("data-state")).toBe("open");
  expect(content?.textContent).toContain("Inspecting module graph");
  expect(rendered.queryByRole("button")).toBeNull();
  expect(rendered.container.querySelector("svg")).toBeNull();
});

test("AssistantThinkingCollapsible renders an interactive toggle button with chevron once thinking finishes", () => {
  const rendered = render(
    <AppearanceProvider>
      <AssistantThinkingCollapsible
        message={assistantMessage({ aux: { thinking: "Checked all call sites" } })}
        reasoningLive={false}
        collapseDuringToolPreview={false}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  const trigger = rendered.getByRole("button", { name: "Thought" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.querySelector("svg")).not.toBeNull();

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(rendered.getByText("Checked all call sites")).toBeTruthy();
});

test("AssistantCompactionCollapsible renders a non-interactive header during pending placeholder and live auto-expansion", () => {
  const pendingAuxState: PendingAssistantAux = {
    kind: "compacting",
    statusText: "| Compacting…",
  };

  const placeholderView = render(
    <AppearanceProvider>
      <AssistantCompactionCollapsible
        message={assistantMessage({ pending: true, aux: { compaction: "Compacting…" } })}
        pendingAuxState={pendingAuxState}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  expect(placeholderView.getByText("Compacting")).toBeTruthy();
  expect(placeholderView.queryByRole("button")).toBeNull();
  expect(placeholderView.container.querySelector("svg")).toBeNull();

  placeholderView.rerender(
    <AppearanceProvider>
      <AssistantCompactionCollapsible
        message={assistantMessage({
          pending: true,
          aux: { compaction: "Summarizing prior turns" },
        })}
        pendingAuxState={pendingAuxState}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  const content = placeholderView.container.querySelector(
    '[data-slot="animated-collapse-content"]',
  );
  expect(content?.getAttribute("data-state")).toBe("open");
  expect(content?.textContent).toContain("Summarizing prior turns");
  expect(placeholderView.queryByRole("button")).toBeNull();
  expect(placeholderView.container.querySelector("svg")).toBeNull();
});

test("AssistantCompactionCollapsible renders an interactive toggle button once compaction finishes", () => {
  const rendered = render(
    <AppearanceProvider>
      <AssistantCompactionCollapsible
        message={assistantMessage({ aux: { compaction: "Compacted earlier context" } })}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </AppearanceProvider>,
  );

  const trigger = rendered.getByRole("button", { name: "Compacted" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.querySelector("svg")).not.toBeNull();

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(rendered.getByText("Compacted earlier context")).toBeTruthy();
});
