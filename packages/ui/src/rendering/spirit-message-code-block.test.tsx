/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TokensResult } from "shiki";
import type { CodeHighlighterPlugin } from "streamdown";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SpiritMessageCodeBlock } from "./spirit-message-code-block.js";

function createControlledAsyncCodePlugin() {
  const pending: Array<{ code: string; resolve: () => void }> = [];
  let highlightCalls = 0;

  const plugin: CodeHighlighterPlugin = {
    name: "shiki",
    type: "code-highlighter",
    supportsLanguage: (lang) => lang === "ts" || lang === "typescript",
    getSupportedLanguages: () => ["ts", "typescript"],
    getThemes: () => ["light-plus", "dark-plus"],
    highlight({ code }, callback) {
      highlightCalls += 1;
      const result: TokensResult = {
        tokens: code.split("\n").map((line) => [
          {
            content: line,
            color: "#0000ff",
            htmlStyle: { color: "#0000ff" },
            offset: 0,
          },
        ]),
      };
      if (callback) {
        pending.push({
          code,
          resolve: () => callback(result),
        });
      }
      return null;
    },
  };

  return {
    plugin,
    pending,
    getHighlightCalls: () => highlightCalls,
  };
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

describe("SpiritMessageCodeBlock streaming throttle", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.useRealTimers();
  });

  it("throttles rapid streaming deltas even while the initial async highlight is still pending", () => {
    vi.useFakeTimers();
    const { plugin, pending, getHighlightCalls } = createControlledAsyncCodePlugin();

    act(() => {
      root?.render(
        <SpiritMessageCodeBlock
          code="const a = 1;"
          language="ts"
          isIncomplete
          codePlugin={plugin}
        />,
      );
    });
    expect(getHighlightCalls()).toBe(1);
    expect(pending).toHaveLength(1);
    const initialPending = pending[0]!;

    // Stream rapid deltas while the initial async highlight has not resolved yet.
    let code = "const a = 1;";
    for (let i = 2; i <= 5; i += 1) {
      act(() => {
        vi.advanceTimersByTime(15);
      });
      code += `\nconst v${i} = ${i};`;
      act(() => {
        root?.render(
          <SpiritMessageCodeBlock code={code} language="ts" isIncomplete codePlugin={plugin} />,
        );
      });
    }

    // Must not dispatch unthrottled highlights per chunk while inside the 120ms window.
    expect(getHighlightCalls()).toBe(1);
    expect(pending).toHaveLength(1);

    // Advancing past the 120ms throttle window dispatches one trailing highlight with latest code.
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(getHighlightCalls()).toBe(2);
    expect(pending).toHaveLength(2);
    expect(pending[1]!.code).toBe(code);

    // Stale initial callback resolving late must be ignored.
    act(() => {
      initialPending.resolve();
    });
    const firstTokenColor = () =>
      (host!.querySelector("code span span") as HTMLElement | null)?.style.getPropertyValue(
        "--sdm-c",
      );
    expect(firstTokenColor()).not.toBe("#0000ff");

    // Resolving the latest highlight applies its tokens.
    act(() => {
      pending[1]!.resolve();
    });
    expect(firstTokenColor()).toBe("#0000ff");
    expect(host!.querySelector("code")?.textContent).toBe(code);

    // Completing the fence triggers an immediate final highlight without waiting for throttle.
    const finalCode = `${code}\nconst done = true;`;
    act(() => {
      root?.render(
        <SpiritMessageCodeBlock
          code={finalCode}
          language="ts"
          isIncomplete={false}
          codePlugin={plugin}
        />,
      );
    });
    expect(getHighlightCalls()).toBe(3);
    expect(pending[2]!.code).toBe(finalCode);
  });
});
