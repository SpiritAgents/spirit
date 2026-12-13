/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  DESKTOP_OVERLAY_LIST_FILTER_INPUT,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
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

describe("Input and Textarea focus and invalid styling", () => {
  it("gives standalone Input a visible focus ring and destructive invalid border", () => {
    const host = renderIntoBody(<Input aria-label="Name" aria-invalid="true" />);
    const input = host.querySelector<HTMLInputElement>('[data-slot="input"]');
    expect(input).not.toBeNull();

    const tokens = input?.className.split(/\s+/) ?? [];
    expect(tokens).toContain("focus-visible:border-outline-border-hover");
    expect(tokens).toContain("focus-visible:ring-2");
    expect(tokens).toContain("focus-visible:ring-ring/50");
    expect(tokens).toContain("aria-invalid:border-destructive");
    expect(tokens).toContain("aria-invalid:focus-visible:border-destructive");
  });

  it("gives standalone Textarea a visible focus ring and destructive invalid border", () => {
    const host = renderIntoBody(<Textarea aria-label="Notes" aria-invalid="true" />);
    const textarea = host.querySelector<HTMLTextAreaElement>('[data-slot="textarea"]');
    expect(textarea).not.toBeNull();

    const tokens = textarea?.className.split(/\s+/) ?? [];
    expect(tokens).toContain("focus-visible:border-outline-border-hover");
    expect(tokens).toContain("focus-visible:ring-2");
    expect(tokens).toContain("focus-visible:ring-ring/50");
    expect(tokens).toContain("aria-invalid:border-destructive");
    expect(tokens).toContain("aria-invalid:focus-visible:border-destructive");
  });

  it("moves focus ring and invalid border to the outer shell on DesktopFormInput", () => {
    const host = renderIntoBody(<DesktopFormInput aria-label="API Key" aria-invalid="true" />);
    const shell = host.firstElementChild as HTMLElement | null;
    const input = host.querySelector<HTMLInputElement>('[data-slot="input"]');
    expect(shell).not.toBeNull();
    expect(input).not.toBeNull();
    expect(input?.getAttribute("aria-invalid")).toBe("true");

    const shellTokens = shell?.className.split(/\s+/) ?? [];
    expect(shellTokens).toContain("has-[:focus-visible]:border-outline-border-hover");
    expect(shellTokens).toContain("has-[:focus-visible]:ring-2");
    expect(shellTokens).toContain("has-[:focus-visible]:ring-ring/50");
    expect(shellTokens).toContain("has-[[aria-invalid=true]]:border-destructive");
    expect(shellTokens).toContain("has-[[aria-invalid=true]:focus-visible]:border-destructive");

    const innerTokens = input?.className.split(/\s+/) ?? [];
    expect(innerTokens).toContain("focus-visible:ring-0");
    expect(innerTokens).not.toContain("focus-visible:ring-2");
  });

  it("moves focus ring and invalid border to the outer shell on DesktopFormTextarea", () => {
    const host = renderIntoBody(
      <DesktopFormTextarea aria-label="Description" aria-invalid="true" />,
    );
    const shell = host.firstElementChild as HTMLElement | null;
    const textarea = host.querySelector<HTMLTextAreaElement>('[data-slot="textarea"]');
    expect(shell).not.toBeNull();
    expect(textarea).not.toBeNull();
    expect(textarea?.getAttribute("aria-invalid")).toBe("true");

    const shellTokens = shell?.className.split(/\s+/) ?? [];
    expect(shellTokens).toContain("has-[:focus-visible]:border-outline-border-hover");
    expect(shellTokens).toContain("has-[:focus-visible]:ring-2");
    expect(shellTokens).toContain("has-[:focus-visible]:ring-ring/50");
    expect(shellTokens).toContain("has-[[aria-invalid=true]]:border-destructive");
    expect(shellTokens).toContain("has-[[aria-invalid=true]:focus-visible]:border-destructive");

    const innerTokens = textarea?.className.split(/\s+/) ?? [];
    expect(innerTokens).toContain("focus-visible:ring-0");
    expect(innerTokens).not.toContain("focus-visible:ring-2");
  });

  it("keeps focus ring on unshelled ghost filter inputs while suppressing it on shelled filter inputs", () => {
    const host = renderIntoBody(
      <>
        <Input aria-label="Shelled filter" className={DESKTOP_OVERLAY_LIST_FILTER_INPUT} />
        <Input aria-label="Ghost filter" className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST} />
      </>,
    );
    const inputs = host.querySelectorAll<HTMLInputElement>('[data-slot="input"]');
    expect(inputs).toHaveLength(2);

    const shelledTokens = inputs[0]?.className.split(/\s+/) ?? [];
    expect(shelledTokens).toContain("focus-visible:ring-0");
    expect(shelledTokens).not.toContain("focus-visible:ring-2");

    const ghostTokens = inputs[1]?.className.split(/\s+/) ?? [];
    expect(ghostTokens).toContain("focus-visible:ring-2");
    expect(ghostTokens).toContain("focus-visible:ring-ring/50");
    expect(ghostTokens).not.toContain("focus-visible:ring-0");
  });
});
