/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import type { TokensResult } from "shiki";
import { afterEach, expect, test, vi } from "vitest";

import {
  JsonToolArgumentsHighlight,
  ShellToolCommandHighlight,
} from "@/components/shell-tool-command-highlight";
import { spiritShikiCodePlugin } from "@spiritagent/ui/rendering/spirit-shiki-code-plugin";

function makeHighlightedTokens(code: string, color: string): TokensResult {
  return {
    tokens: [
      [
        {
          content: code,
          offset: 0,
          htmlStyle: { color },
        },
      ],
    ],
    fg: undefined,
    bg: undefined,
    themeName: "light-plus",
    rootStyle: undefined,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("ShellToolCommandHighlight ignores stale out-of-order async Shiki callbacks", async () => {
  const callbacks = new Map<string, (result: TokensResult) => void>();

  vi.spyOn(spiritShikiCodePlugin, "supportsLanguage").mockReturnValue(true);
  vi.spyOn(spiritShikiCodePlugin, "highlight").mockImplementation((options, callback) => {
    if (callback) {
      callbacks.set(options.code, callback as (result: TokensResult) => void);
    }
    return null;
  });

  const { container, rerender } = render(<ShellToolCommandHighlight command="git status" />);

  // Rapidly update to a new command before the first async highlight resolves.
  rerender(<ShellToolCommandHighlight command="git diff --stat" />);

  // Second command resolves first.
  act(() => {
    callbacks.get("git diff --stat")?.(makeHighlightedTokens("git diff --stat", "#005cc5"));
  });

  const styledSpan = () => container.querySelector<HTMLElement>("code span[style]");
  expect(styledSpan()?.textContent).toBe("git diff --stat");
  expect(styledSpan()?.style.getPropertyValue("--sdm-c")).toBe("#005cc5");

  // Stale callback for the first command resolves later: must NOT clobber B back to plain text.
  act(() => {
    callbacks.get("git status")?.(makeHighlightedTokens("git status", "#d73a49"));
  });

  expect(styledSpan()?.textContent).toBe("git diff --stat");
  expect(styledSpan()?.style.getPropertyValue("--sdm-c")).toBe("#005cc5");
});

test("JsonToolArgumentsHighlight cancels queued sync microtasks on rapid updates and unmount", async () => {
  const pendingCallbacks: Array<() => void> = [];

  vi.spyOn(spiritShikiCodePlugin, "supportsLanguage").mockReturnValue(true);
  vi.spyOn(spiritShikiCodePlugin, "highlight").mockImplementation((options, callback) => {
    if (options.code === '{"step":1}') {
      return makeHighlightedTokens(options.code, "#d73a49");
    }
    if (callback) {
      pendingCallbacks.push(() =>
        (callback as (result: TokensResult) => void)(
          makeHighlightedTokens(options.code, "#22863a"),
        ),
      );
    }
    return null;
  });

  const { container, rerender, unmount } = render(
    <JsonToolArgumentsHighlight argumentsJson='{"step":1}' />,
  );

  // Rerender synchronously before step 1's queueMicrotask flushes.
  rerender(<JsonToolArgumentsHighlight argumentsJson='{"step":2}' />);

  // Step 2 resolves via async callback, then flush microtasks (including cancelled step 1).
  await act(async () => {
    pendingCallbacks.pop()?.();
    await Promise.resolve();
  });

  const styledSpan = container.querySelector<HTMLElement>("code span[style]");
  expect(styledSpan?.textContent).toBe('{"step":2}');
  expect(styledSpan?.style.getPropertyValue("--sdm-c")).toBe("#22863a");

  // Unmount and ensure late callbacks do not throw or warn.
  unmount();
  act(() => {
    for (const run of pendingCallbacks) {
      run();
    }
  });
});
