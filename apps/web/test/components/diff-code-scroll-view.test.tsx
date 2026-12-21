/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import type { TokensResult } from "shiki";
import { afterEach, expect, test, vi } from "vitest";

import { DiffCodeScrollView } from "@/components/diff-code-scroll-view";
import type { DiffDisplayLine } from "@spiritagent/ui/rendering/diff-display-lines";
import { spiritShikiCodePlugin } from "@spiritagent/ui/rendering/spirit-shiki-code-plugin";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function buildLines(count: number): DiffDisplayLine[] {
  return Array.from({ length: count }, (_, idx) => ({
    kind: idx % 3 === 0 ? "normal" : idx % 3 === 1 ? "delete" : "insert",
    content: `const value_${idx} = ${idx};`,
    oldLineNumber: idx % 3 !== 2 ? idx + 1 : undefined,
    newLineNumber: idx % 3 !== 1 ? idx + 1 : undefined,
  }));
}

function spyShikiHighlight() {
  return vi.spyOn(spiritShikiCodePlugin, "highlight").mockImplementation(({ code }, callback) => {
    const result: TokensResult = {
      tokens: code
        .split("\n")
        .map((line) => [
          { content: line, color: "#112233", htmlStyle: { color: "#112233" }, offset: 0 },
        ]),
    };
    callback?.(result);
    return result;
  });
}

test("DiffCodeScrollView defers Shiki passes during large streaming bursts and highlights once settled", async () => {
  vi.useFakeTimers();
  const highlightSpy = spyShikiHighlight();
  const base = buildLines(500);

  const { rerender } = render(
    <DiffCodeScrollView lines={base} languageId="typescript" followTail />,
  );
  expect(highlightSpy).toHaveBeenCalledTimes(0);

  // Rapid streaming chunks every 35ms stay plain-tokenized without firing Shiki.
  let latest = base;
  for (let step = 1; step <= 10; step += 1) {
    latest = [
      ...base,
      ...Array.from({ length: step }, (_, k) => ({
        kind: "insert" as const,
        content: `const extra_${k} = ${k};`,
        newLineNumber: 501 + k,
      })),
    ];
    rerender(<DiffCodeScrollView lines={latest} languageId="typescript" followTail />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(35);
    });
  }
  expect(highlightSpy).toHaveBeenCalledTimes(0);

  // Settling followTail=false triggers immediate Shiki highlighting (2 batched calls for mixed diff).
  rerender(<DiffCodeScrollView lines={latest} languageId="typescript" followTail={false} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(highlightSpy).toHaveBeenCalledTimes(2);
});

test("DiffCodeScrollView throttles small streaming diffs without starving live updates", async () => {
  vi.useFakeTimers();
  const highlightSpy = spyShikiHighlight();
  const base = buildLines(40);

  const { rerender } = render(
    <DiffCodeScrollView lines={base} languageId="typescript" followTail />,
  );
  // Initial render highlights the initial 40-line snapshot once (2 calls).
  expect(highlightSpy).toHaveBeenCalledTimes(2);

  // 10 updates spaced 25ms apart (~250ms total) only flush once on the 180ms throttle cadence.
  for (let step = 1; step <= 10; step += 1) {
    rerender(
      <DiffCodeScrollView lines={buildLines(40 + step)} languageId="typescript" followTail />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25);
    });
  }
  expect(highlightSpy.mock.calls.length).toBeLessThanOrEqual(4);
});

test("DiffCodeScrollView throttles chunks starting from empty lines and avoids stale flash when re-entering followTail", async () => {
  vi.useFakeTimers();
  const highlightSpy = spyShikiHighlight();

  const { container, rerender } = render(
    <DiffCodeScrollView lines={[]} languageId="typescript" followTail />,
  );
  expect(highlightSpy).toHaveBeenCalledTimes(0);

  // Chunks arriving within the first 120ms only commit the leading edge, not every chunk.
  for (let step = 1; step <= 5; step += 1) {
    rerender(
      <DiffCodeScrollView lines={buildLines(10 + step)} languageId="typescript" followTail />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
  }
  expect(highlightSpy).toHaveBeenCalledTimes(2);

  // Settle and update lines while followTail is false, then re-enable followTail.
  const settledLines = buildLines(25);
  rerender(<DiffCodeScrollView lines={settledLines} languageId="typescript" followTail={false} />);
  await act(async () => {
    await Promise.resolve();
  });
  rerender(<DiffCodeScrollView lines={settledLines} languageId="typescript" followTail />);
  expect(container.textContent).toContain("value_24");
});
