/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { EditFileLineDeltaBadge } from "./edit-file-line-delta-badge.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function getAccessibleTextNodes(container: HTMLElement): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parentElement = node.parentElement;
    if (parentElement && !parentElement.closest('[aria-hidden="true"]')) {
      const value = node.textContent?.trim();
      if (value) {
        texts.push(value);
      }
    }
    node = walker.nextNode();
  }
  return texts;
}

describe("EditFileLineDeltaBadge", () => {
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

  function renderBadge(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("exposes screen-reader text for added and removed counts while keeping animated digits aria-hidden", () => {
    const container = renderBadge(<EditFileLineDeltaBadge delta={{ added: 12, removed: 4 }} />);

    expect(getAccessibleTextNodes(container)).toEqual(["+12 -4"]);
    expect(container.querySelector(".sr-only")?.textContent).toBe("+12 -4");
  });

  it("exposes only non-zero sides", () => {
    const addedOnly = renderBadge(<EditFileLineDeltaBadge delta={{ added: 7, removed: 0 }} />);
    expect(getAccessibleTextNodes(addedOnly)).toEqual(["+7"]);

    act(() => {
      root?.render(<EditFileLineDeltaBadge delta={{ added: 0, removed: 3 }} />);
    });
    expect(getAccessibleTextNodes(addedOnly)).toEqual(["-3"]);
  });

  it("supports a custom aria-label override", () => {
    const container = renderBadge(
      <EditFileLineDeltaBadge
        delta={{ added: 5, removed: 2 }}
        aria-label="5 lines added, 2 lines removed"
      />,
    );

    expect(getAccessibleTextNodes(container)).toEqual(["5 lines added, 2 lines removed"]);
  });

  it("renders nothing when both counts are zero or negative", () => {
    const container = renderBadge(<EditFileLineDeltaBadge delta={{ added: 0, removed: 0 }} />);
    expect(container.innerHTML).toBe("");
  });
});
