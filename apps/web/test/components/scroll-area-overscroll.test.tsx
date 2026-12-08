/** @vitest-environment jsdom */

import "./setup";

import { render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { DiffCodeScrollView } from "@/components/diff-code-scroll-view";
import { ScrollArea } from "@/components/ui/scroll-area";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function viewportClassName(container: HTMLElement): string {
  const viewport = container.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
  expect(viewport).not.toBeNull();
  return viewport?.className ?? "";
}

test("ScrollArea defaults to auto overscroll so nested vertical scrollers preserve scroll chaining", () => {
  const { container } = render(
    <ScrollArea>
      <div>content</div>
    </ScrollArea>,
  );

  const classes = viewportClassName(container);
  expect(classes).not.toContain("overscroll-contain");
  expect(classes).not.toContain("overscroll-y-contain");
  expect(classes).not.toContain("overscroll-x-contain");
});

test("ScrollArea overscroll='contain' scopes containment to active scroll axes", () => {
  const vertical = render(
    <ScrollArea overscroll="contain">
      <div>vertical</div>
    </ScrollArea>,
  );
  expect(viewportClassName(vertical.container)).toContain("overscroll-y-contain");
  expect(viewportClassName(vertical.container)).not.toContain("overscroll-x-contain");

  const horizontal = render(
    <ScrollArea scrollbars="horizontal" overscroll="contain">
      <div>horizontal</div>
    </ScrollArea>,
  );
  expect(viewportClassName(horizontal.container)).toContain("overscroll-x-contain");
  expect(viewportClassName(horizontal.container)).not.toContain("overscroll-y-contain");

  const both = render(
    <ScrollArea scrollbars="both" overscroll="contain">
      <div>both</div>
    </ScrollArea>,
  );
  expect(viewportClassName(both.container)).toContain("overscroll-contain");
});

test("ScrollArea explicit axis containment and DiffCodeScrollView keep vertical chaining while containing horizontal bounce", () => {
  const explicitX = render(
    <ScrollArea scrollbars="both" overscroll="contain-x">
      <div>diff</div>
    </ScrollArea>,
  );
  const explicitXClasses = viewportClassName(explicitX.container);
  expect(explicitXClasses).toContain("overscroll-x-contain");
  expect(explicitXClasses).not.toContain("overscroll-y-contain");
  expect(explicitXClasses).not.toContain("overscroll-contain");

  const diff = render(
    <DiffCodeScrollView
      lines={[{ kind: "normal", content: "const value = 1;" }]}
      languageId="typescript"
    />,
  );
  const diffClasses = viewportClassName(diff.container);
  expect(diffClasses).toContain("overscroll-x-contain");
  expect(diffClasses).not.toContain("overscroll-y-contain");
  expect(diffClasses).not.toContain("overscroll-contain");
});
