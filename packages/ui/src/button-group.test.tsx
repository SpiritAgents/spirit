/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Button } from "./button.js";
import { ButtonGroup } from "./button-group.js";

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

async function readThemeCss(): Promise<string> {
  const fsSpecifier = "node:fs";
  const pathSpecifier = "node:path";
  const urlSpecifier = "node:url";
  const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync(path: string, encoding: "utf8"): string;
  };
  const pathModule = (await import(/* @vite-ignore */ pathSpecifier)) as {
    dirname(path: string): string;
    resolve(...paths: string[]): string;
  };
  const urlModule = (await import(/* @vite-ignore */ urlSpecifier)) as {
    fileURLToPath(url: string): string;
  };
  const currentFilePath = urlModule.fileURLToPath(import.meta.url);
  return fsModule.readFileSync(
    pathModule.resolve(pathModule.dirname(currentFilePath), "theme.css"),
    "utf8",
  );
}

describe("ButtonGroup outline focus-visible styling", () => {
  it("separates :focus-visible from hover/open shadow rules and preserves the outer focus ring", async () => {
    const themeCss = await readThemeCss();

    const hoverRuleMatch = themeCss.match(
      /\[data-slot="button-group"\]:has\(> \[data-variant="outline"\]\)\s*>\s*:where\(([\s\S]*?)\)\s*\{([\s\S]*?)\}/,
    );
    expect(hoverRuleMatch).not.toBeNull();
    expect(hoverRuleMatch?.[1]).not.toContain(":focus-visible");
    expect(hoverRuleMatch?.[2]).toContain("z-index: 1;");
    expect(hoverRuleMatch?.[2]).not.toContain("--tw-ring-color");

    const focusRuleMatch = themeCss.match(
      /\[data-slot="button-group"\]:has\(> \[data-variant="outline"\]\)\s*>\s*:focus-visible\s*\{([\s\S]*?)\}/,
    );
    expect(focusRuleMatch).not.toBeNull();
    expect(focusRuleMatch?.[1]).toContain("z-index: 2;");
    expect(focusRuleMatch?.[1]).toContain("0 0 0 1px var(--outline-border-hover, var(--border))");
    expect(focusRuleMatch?.[1]).toContain(
      "0 0 0 3px var(--tw-ring-color, color-mix(in oklab, var(--ring) 50%, transparent))",
    );
  });

  it("renders outline buttons inside ButtonGroup with ring color utilities for --tw-ring-color", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <ButtonGroup>
          <Button variant="outline">First</Button>
          <Button variant="outline">Second</Button>
        </ButtonGroup>,
      );
    });

    const group = container.querySelector<HTMLElement>('[data-slot="button-group"]');
    const buttons = container.querySelectorAll<HTMLButtonElement>('[data-slot="button"]');
    expect(group?.getAttribute("data-orientation")).toBe("horizontal");
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.getAttribute("data-variant")).toBe("outline");
      const tokens = button.className.split(/\s+/);
      expect(tokens).toContain("focus-visible:ring-2");
      expect(tokens).toContain("focus-visible:ring-ring/50");
    }
  });
});
