/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type { TokensResult } from "shiki";
import { StreamdownContext, type CodeHighlighterPlugin } from "streamdown";
import { afterEach, expect, test, vi } from "vitest";

import type { DiffDisplayLine } from "@spiritagent/ui/rendering/diff-display-lines";
import {
  highlightDiffLines,
  plainDiffLineTokens,
  useDiffLineHighlight,
} from "@spiritagent/ui/rendering/diff-line-highlight";
import { spiritShikiCodePlugin } from "@spiritagent/ui/rendering/spirit-shiki-code-plugin";
import { SpiritMessageCodeBlock } from "@spiritagent/ui/rendering/spirit-message-code-block";
import * as codeHighlightModule from "@spiritagent/ui/rendering/spirit-message-code-highlight";
import { UnifiedDiffCodeView } from "@spiritagent/ui/rendering/unified-diff-code-view";

afterEach(() => {
  vi.restoreAllMocks();
});

function buildMixedDiffLines(count: number): DiffDisplayLine[] {
  const lines: DiffDisplayLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (let i = 0; i < count; i += 1) {
    const mod = i % 3;
    if (mod === 0) {
      lines.push({
        kind: "normal",
        content: `const ctx_${i} = ${i};`,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      });
      oldLine += 1;
      newLine += 1;
    } else if (mod === 1) {
      lines.push({
        kind: "delete",
        content: `const old_${i} = ${i};`,
        oldLineNumber: oldLine,
      });
      oldLine += 1;
    } else {
      lines.push({
        kind: "insert",
        content: `const next_${i} = ${i};`,
        newLineNumber: newLine,
      });
      newLine += 1;
    }
  }
  return lines;
}

function mockBatchedShikiHighlight() {
  return vi.spyOn(spiritShikiCodePlugin, "highlight").mockImplementation(({ code }, callback) => {
    const result: TokensResult = {
      tokens: code.split("\n").map((line) => [
        {
          content: line,
          color: "#112233",
          htmlStyle: { color: "#112233" },
          offset: 0,
        },
      ]),
    };
    callback?.(result);
    return result;
  });
}

test("highlightDiffLines batches a 500-line mixed diff into 2 Shiki calls and returns 500 tokenized lines", async () => {
  const highlightSpy = mockBatchedShikiHighlight();
  const lines = buildMixedDiffLines(500);

  const tokens = await highlightDiffLines(lines, "typescript");

  expect(highlightSpy).toHaveBeenCalledTimes(2);
  expect(tokens).toHaveLength(500);
  for (let i = 0; i < lines.length; i += 1) {
    expect(tokens[i]?.[0]?.content).toBe(lines[i]!.content);
    expect(tokens[i]?.[0]?.color).toBe("#112233");
  }
});

test("highlightDiffLines batches a 500-line insert-only diff into 1 Shiki call", async () => {
  const highlightSpy = mockBatchedShikiHighlight();
  const lines: DiffDisplayLine[] = Array.from({ length: 500 }, (_, index) => ({
    kind: index % 2 === 0 ? "normal" : "insert",
    content: `const added_${index} = ${index};`,
    oldLineNumber: index % 2 === 0 ? index + 1 : undefined,
    newLineNumber: index + 1,
  }));

  const tokens = await highlightDiffLines(lines, "typescript");

  expect(highlightSpy).toHaveBeenCalledTimes(1);
  expect(tokens).toHaveLength(500);
  expect(tokens[0]?.[0]?.content).toBe("const added_0 = 0;");
  expect(tokens[499]?.[0]?.content).toBe("const added_499 = 499;");
});

test("useDiffLineHighlight highlights 500 diff lines using at most 2 Shiki calls", async () => {
  const highlightSpy = mockBatchedShikiHighlight();
  const lines = buildMixedDiffLines(500);

  function Harness() {
    const highlighted = useDiffLineHighlight(lines, "typescript");
    return (
      <div
        data-testid="probe"
        data-count={highlighted.length}
        data-first-color={highlighted[0]?.[0]?.color ?? ""}
        data-last-content={highlighted[499]?.[0]?.content ?? ""}
      />
    );
  }

  const { getByTestId } = render(<Harness />);
  await waitFor(() => {
    expect(getByTestId("probe").getAttribute("data-first-color")).toBe("#112233");
  });
  expect(highlightSpy).toHaveBeenCalledTimes(2);
  expect(getByTestId("probe").getAttribute("data-count")).toBe("500");
  expect(getByTestId("probe").getAttribute("data-last-content")).toBe(lines[499]!.content);
});

test("UnifiedDiffCodeView renders small diffs (<=100 lines) directly and virtualizes large diffs (>100 lines)", () => {
  const smallLines = buildMixedDiffLines(60);
  const smallTokens = plainDiffLineTokens(smallLines);

  const smallRender = render(
    <UnifiedDiffCodeView lines={smallLines} highlightedLines={smallTokens} gutter="unified" />,
  );
  expect(smallRender.container.querySelector('[data-diff-virtualized="true"]')).toBeNull();
  expect(smallRender.container.querySelectorAll(".unified-diff-line")).toHaveLength(60);
  smallRender.unmount();

  const largeLines = buildMixedDiffLines(500);
  const largeTokens = plainDiffLineTokens(largeLines);

  const largeRender = render(
    <div
      data-testid="scroll-viewport"
      data-radix-scroll-area-viewport=""
      style={{ overflowY: "auto", height: "360px" }}
    >
      <UnifiedDiffCodeView lines={largeLines} highlightedLines={largeTokens} gutter="unified" />
    </div>,
  );

  expect(largeRender.container.querySelector('[data-diff-virtualized="true"]')).not.toBeNull();
  const initialRenderedRows = largeRender.container.querySelectorAll(".unified-diff-line");
  expect(initialRenderedRows.length).toBeGreaterThan(0);
  expect(initialRenderedRows.length).toBeLessThan(120);
  expect(largeRender.container.querySelector('[data-diff-virtual-spacer="bottom"]')).not.toBeNull();

  // Scrolling down updates the virtualized slice and renders a top spacer.
  const viewport = largeRender.getByTestId("scroll-viewport");
  Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 360 });
  Object.defineProperty(viewport, "scrollTop", { configurable: true, writable: true, value: 3600 });

  const rafQueue: FrameRequestCallback[] = [];
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });

  fireEvent.scroll(viewport);
  act(() => {
    while (rafQueue.length > 0) {
      rafQueue.shift()!(performance.now());
    }
  });

  expect(largeRender.container.querySelector('[data-diff-virtual-spacer="top"]')).not.toBeNull();
  const scrolledText = largeRender.container.textContent ?? "";
  expect(scrolledText).toContain("200");
  expect(largeRender.container.querySelectorAll(".unified-diff-line").length).toBeLessThan(120);
});

test("SpiritMessageCodeBlock memoizes code body rendering across unrelated re-renders", async () => {
  const renderBodySpy = vi.spyOn(codeHighlightModule, "renderHighlightedCodeBody");
  const plugin: CodeHighlighterPlugin = {
    name: "shiki",
    type: "code-highlighter",
    supportsLanguage: (lang) => lang === "ts",
    getSupportedLanguages: () => ["ts"],
    getThemes: () => ["light-plus", "dark-plus"],
    highlight({ code }) {
      return {
        tokens: code.split("\n").map((line) => [
          {
            content: line,
            color: "#112233",
            htmlStyle: { color: "#112233" },
            offset: 0,
          },
        ]),
      };
    },
  };

  const baseContext = {
    shikiTheme: undefined,
    controls: false,
    isAnimating: false,
    lineNumbers: false,
    mode: "static" as const,
    mermaid: undefined,
    linkSafety: { enabled: false },
  } as unknown as React.ContextType<typeof StreamdownContext>;

  const { rerender } = render(
    <StreamdownContext.Provider value={baseContext}>
      <SpiritMessageCodeBlock
        code="const x = 1;"
        language="ts"
        isIncomplete={false}
        codePlugin={plugin}
      />
    </StreamdownContext.Provider>,
  );

  // Flush the queued microtask from synchronous highlight result so displayResult settles.
  await act(async () => {
    await Promise.resolve();
  });
  const callsAfterHighlight = renderBodySpy.mock.calls.length;

  for (let i = 0; i < 3; i += 1) {
    rerender(
      <StreamdownContext.Provider value={{ ...baseContext }}>
        <SpiritMessageCodeBlock
          code="const x = 1;"
          language="ts"
          isIncomplete={false}
          codePlugin={plugin}
        />
      </StreamdownContext.Provider>,
    );
  }

  expect(renderBodySpy.mock.calls.length).toBe(callsAfterHighlight);
});
