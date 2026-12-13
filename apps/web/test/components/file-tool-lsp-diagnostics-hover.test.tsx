/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { LspWriteDiagnosticsUi } from "@spiritagent/agent-core";
import {
  FileToolLspDiagnosticsHover,
  FileToolLspDiagnosticsHoverTrigger,
} from "@/components/file-tool-lsp-diagnostics-hover";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ObserverStub);
vi.stubGlobal("IntersectionObserver", ObserverStub);

const originalElementFromPoint = document.elementFromPoint;

const SAMPLE_DIAGNOSTICS: LspWriteDiagnosticsUi = {
  relativePath: "src/app.ts",
  items: [
    {
      severity: "error",
      line: 12,
      column: 5,
      source: "ts",
      code: 2322,
      message: "Type 'string' is not assignable to type 'number'.",
    },
    {
      severity: "warning",
      line: 24,
      column: 1,
      source: "oxlint",
      message: "Unused variable 'foo'.",
    },
  ],
};

afterEach(() => {
  document.elementFromPoint = originalElementFromPoint;
  vi.useRealTimers();
});

test("keeps diagnostics panel open when pointer moves onto scrollable list and isolates wheel scrolling", async () => {
  const onPointerEnter = vi.fn();
  const onOuterWheel = vi.fn();
  let hitElement: Element | null = null;
  document.elementFromPoint = () => hitElement;

  render(
    <div onWheel={onOuterWheel}>
      <TooltipProvider delayDuration={0}>
        <FileToolLspDiagnosticsHover itemId="tool-hover" diagnostics={SAMPLE_DIAGNOSTICS}>
          <FileToolLspDiagnosticsHoverTrigger itemId="tool-hover" diagnostics={SAMPLE_DIAGNOSTICS}>
            <button type="button" onPointerEnter={onPointerEnter}>
              Edit src/app.ts
            </button>
          </FileToolLspDiagnosticsHoverTrigger>
        </FileToolLspDiagnosticsHover>
      </TooltipProvider>
    </div>,
  );

  const trigger = screen.getByRole("button", { name: "Edit src/app.ts" });
  hitElement = trigger;
  fireEvent.pointerMove(document, { clientX: 20, clientY: 20 });
  fireEvent.pointerEnter(trigger, { clientX: 20, clientY: 20 });
  expect(onPointerEnter).toHaveBeenCalledTimes(1);

  const tooltip = await waitFor(() => screen.getByRole("tooltip"), { timeout: 1500 });
  expect(tooltip.className).not.toContain("pointer-events-none");
  expect(tooltip.style.pointerEvents).not.toBe("none");

  const list = tooltip.querySelector("ul");
  expect(list).not.toBeNull();
  expect(list?.className).toContain("max-h-64");
  expect(list?.className).toContain("overflow-y-auto");

  // Move pointer off the trigger and into the diagnostics list; hoverable content keeps it open.
  hitElement = list;
  fireEvent.pointerLeave(trigger, { relatedTarget: list });
  fireEvent.pointerMove(document, { clientX: 240, clientY: 40 });
  fireEvent.pointerEnter(tooltip, { clientX: 240, clientY: 40 });

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

  expect(screen.getByRole("tooltip").textContent).toContain("L12:5");

  if (list) {
    fireEvent.wheel(list, { deltaY: 120 });
  }
  expect(onOuterWheel).not.toHaveBeenCalled();
});

test("opens diagnostics tooltip on keyboard focus with aria-describedby and preserves child focus/blur handlers", async () => {
  const onFocus = vi.fn();
  const onBlur = vi.fn();
  document.elementFromPoint = () => null;

  render(
    <TooltipProvider delayDuration={0}>
      <FileToolLspDiagnosticsHover itemId="tool-kbd" diagnostics={SAMPLE_DIAGNOSTICS}>
        <FileToolLspDiagnosticsHoverTrigger itemId="tool-kbd" diagnostics={SAMPLE_DIAGNOSTICS}>
          <button type="button" onFocus={onFocus} onBlur={onBlur}>
            Edit src/app.ts
          </button>
        </FileToolLspDiagnosticsHoverTrigger>
      </FileToolLspDiagnosticsHover>
    </TooltipProvider>,
  );

  const trigger = screen.getByRole("button", { name: "Edit src/app.ts" });

  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => {
    trigger.focus();
  });
  expect(onFocus).toHaveBeenCalledTimes(1);

  const tooltip = await waitFor(() => screen.getByRole("tooltip"), { timeout: 1500 });
  expect(tooltip.textContent).toContain("src/app.ts");
  expect(tooltip.textContent).toContain("Type 'string' is not assignable to type 'number'.");
  expect(trigger.getAttribute("aria-describedby")).toBe(tooltip.id);

  act(() => {
    trigger.blur();
  });
  expect(onBlur).toHaveBeenCalledTimes(1);

  await waitFor(() => {
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

test("makes plain non-button text triggers keyboard focusable with a focus-visible ring", async () => {
  document.elementFromPoint = () => null;

  render(
    <TooltipProvider delayDuration={0}>
      <FileToolLspDiagnosticsHover itemId="tool-plain" diagnostics={SAMPLE_DIAGNOSTICS}>
        <FileToolLspDiagnosticsHoverTrigger itemId="tool-plain" diagnostics={SAMPLE_DIAGNOSTICS}>
          <p>Write src/app.ts</p>
        </FileToolLspDiagnosticsHoverTrigger>
      </FileToolLspDiagnosticsHover>
    </TooltipProvider>,
  );

  const textTrigger = screen.getByText("Write src/app.ts");
  expect(textTrigger.tabIndex).toBe(0);
  expect(textTrigger.className).toContain("focus-visible:ring-2");

  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => {
    textTrigger.focus();
  });

  const tooltip = await waitFor(() => screen.getByRole("tooltip"), { timeout: 1500 });
  expect(textTrigger.getAttribute("aria-describedby")).toBe(tooltip.id);
  expect(tooltip.textContent).toContain("Unused variable 'foo'.");
});
