/** @vitest-environment jsdom */

import { act, createRef } from "react";
import { expect, it, vi } from "vitest";

import { accessibleText, render } from "../test/render.js";
import { StickyScrollArea } from "./sticky-scroll-area.js";
import { scrollAreaViewport } from "./use-sticky-header-pinned.js";

it("keeps one label outside the bouncing viewport until its section gives way to ordinary rows", () => {
  vi.stubGlobal("CSS", { ...window.CSS, supports: () => true });
  let notify: () => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {}
      disconnect() {}
    },
  );

  const root = createRef<HTMLDivElement>();
  const host = render(
    <StickyScrollArea
      ref={root}
      headingLevel={2}
      sections={[
        { label: "Recent", rows: <button>First</button> },
        { label: "Featured", rows: <button>Second</button> },
      ]}
    >
      {(sections) => (
        <>
          {sections}
          <button>Other</button>
        </>
      )}
    </StickyScrollArea>,
  );
  const viewport = scrollAreaViewport(root.current)!;
  const groups = viewport.querySelectorAll('[role="group"]');
  groups.forEach((group, index) => {
    vi.spyOn(group, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, index * 100 - viewport.scrollTop, 200, 100),
    );
  });
  const originalText = accessibleText(host);
  const scrollTo = (top: number) => {
    act(() => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
      notify();
    });
    expect(accessibleText(host)).toBe(originalText);
    return Array.from(host.querySelectorAll('[aria-hidden="true"]'))
      .filter((element) => !root.current!.contains(element))
      .map((element) => element.textContent);
  };
  expect(scrollTo(40)).toEqual(["Recent"]);
  expect(scrollTo(130)).toEqual(["Featured"]);
  expect(scrollTo(220)).toEqual([]);
  expect(scrollTo(80)).toEqual(["Recent"]);
  expect(scrollTo(0)).toEqual([]);
});
