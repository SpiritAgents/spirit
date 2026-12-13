/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { FractionProgressRing } from "./fraction-progress-ring.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("FractionProgressRing", () => {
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

  it("omits the progress stroke circle when completed is zero", () => {
    const container = renderTree(<FractionProgressRing completed={0} total={5} />);

    expect(container.querySelectorAll("circle")).toHaveLength(1);
  });

  it("renders both track and progress circles when progress is positive", () => {
    const container = renderTree(<FractionProgressRing completed={2} total={5} />);

    expect(container.querySelectorAll("circle")).toHaveLength(2);
  });
});
