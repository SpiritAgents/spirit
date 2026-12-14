/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
} from "./chrome.js";
import { DesktopFormInput, DesktopFormTextarea } from "./desktop-form-field.js";
import { Input } from "./input.js";
import { Textarea } from "./textarea.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

function renderIntoBody(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root?.render(element);
  });

  return container;
}

describe("Text field focus and validation", () => {
  it.each([
    ["Input", Input],
    ["Textarea", Textarea],
    ["DesktopFormInput", DesktopFormInput],
    ["DesktopFormTextarea", DesktopFormTextarea],
  ] as const)("keeps the invalid border without a focus ring on %s", (_, Field) => {
    const host = renderIntoBody(<Field aria-label="Description" aria-invalid="true" />);
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.classList.contains("outline-none")).toBe(true);
    const border = host.firstElementChild!;
    expect(Array.from(border.classList)).toContain(
      border === field
        ? "aria-invalid:border-destructive"
        : "has-[[aria-invalid=true]]:border-destructive",
    );
    expect(host.innerHTML).not.toMatch(/focus-visible\]?:(?:ring|border)/);
  });

  it("keeps both filter variants free of focus rings", () => {
    const host = renderIntoBody(
      <>
        <div className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL}>
          <Input aria-label="Shelled filter" className={DESKTOP_OVERLAY_LIST_FILTER_INPUT} />
        </div>
        <Input aria-label="Ghost filter" className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST} />
      </>,
    );
    expect(host.innerHTML).not.toMatch(/focus-visible\]?:(?:ring|border)/);
  });
});
