/** @vitest-environment jsdom */

import "./setup";

import { act, render, waitFor } from "@testing-library/react";
import type { TokensResult } from "shiki";
import { StreamdownContext, type CodeHighlighterPlugin } from "streamdown";
import { afterEach, expect, test, vi } from "vitest";

import { AgentMarkdownMessage } from "@/components/agent-markdown-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SpiritStreamdownMarkdown } from "@spiritagent/ui/rendering/spirit-streamdown-markdown";
import { SpiritMessageCodeBlock } from "@spiritagent/ui/rendering/spirit-message-code-block";
import {
  mergeStreamingHighlightResult,
  renderHighlightToken,
} from "@spiritagent/ui/rendering/spirit-message-code-highlight";

vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ resolvedDark: false }),
}));

vi.mock("@spiritagent/ui/rendering/spirit-mermaid-chart", () => ({
  SpiritMermaidChart: ({ chart }: { chart: string }) => (
    <div data-testid="mermaid-chart">{chart}</div>
  ),
}));

afterEach(() => {
  vi.useRealTimers();
});

function createControlledCodePlugin() {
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

test("SpiritStreamdownMarkdown and AgentMarkdownMessage keep code and Mermaid blocks mounted when streaming ends", async () => {
  const markdown = [
    "Intro text.",
    "",
    "```ts",
    "const answer: number = 42;",
    "```",
    "",
    "```mermaid",
    "graph TD;",
    "  A-->B;",
    "```",
  ].join("\n");

  const direct = render(
    <SpiritStreamdownMarkdown resolvedDark={false} content={markdown} streaming />,
  );
  await waitFor(() => {
    expect(direct.container.querySelector('[data-streamdown="code-block"]')).not.toBeNull();
    expect(direct.container.querySelector('[data-streamdown="mermaid-block"]')).not.toBeNull();
  });
  const directCodeBefore = direct.container.querySelector('[data-streamdown="code-block"]');
  const directMermaidBefore = direct.container.querySelector('[data-streamdown="mermaid-block"]');

  direct.rerender(
    <SpiritStreamdownMarkdown resolvedDark={false} content={markdown} streaming={false} />,
  );
  expect(direct.container.querySelector('[data-streamdown="code-block"]')).toBe(directCodeBefore);
  expect(direct.container.querySelector('[data-streamdown="mermaid-block"]')).toBe(
    directMermaidBefore,
  );
  expect(directCodeBefore?.isConnected).toBe(true);
  expect(directMermaidBefore?.isConnected).toBe(true);
  direct.unmount();

  const agent = render(
    <TooltipProvider>
      <AgentMarkdownMessage content={markdown} streaming />
    </TooltipProvider>,
  );
  await waitFor(() => {
    expect(agent.container.querySelector('[data-streamdown="code-block"]')).not.toBeNull();
    expect(agent.container.querySelector('[data-streamdown="mermaid-block"]')).not.toBeNull();
  });
  const agentCodeBefore = agent.container.querySelector('[data-streamdown="code-block"]');
  const agentMermaidBefore = agent.container.querySelector('[data-streamdown="mermaid-block"]');

  agent.rerender(
    <TooltipProvider>
      <AgentMarkdownMessage content={markdown} streaming={false} />
    </TooltipProvider>,
  );
  expect(agent.container.querySelector('[data-streamdown="code-block"]')).toBe(agentCodeBefore);
  expect(agent.container.querySelector('[data-streamdown="mermaid-block"]')).toBe(
    agentMermaidBefore,
  );
  expect(agentCodeBefore?.isConnected).toBe(true);
  expect(agentMermaidBefore?.isConnected).toBe(true);
});

test("SpiritMessageCodeBlock throttles streaming highlights, preserves prefix colors, and ignores stale callbacks", () => {
  vi.useFakeTimers();
  const { plugin, pending, getHighlightCalls } = createControlledCodePlugin();

  const { container, rerender } = render(
    <SpiritMessageCodeBlock code="const a = 1;" language="ts" isIncomplete codePlugin={plugin} />,
  );
  expect(getHighlightCalls()).toBe(1);
  expect(pending).toHaveLength(1);

  act(() => {
    pending.shift()!.resolve();
  });
  const lineOneColor = () =>
    (container.querySelector("code span span") as HTMLElement | null)?.style.getPropertyValue(
      "--sdm-c",
    );
  expect(lineOneColor()).toBe("#0000ff");

  // Rapid streaming deltas within the throttle window do not trigger highlight per token
  // and keep the already-highlighted first line colored while rendering new lines immediately.
  let code = "const a = 1;";
  for (let i = 2; i <= 5; i += 1) {
    code += `\nconst v${i} = ${i};`;
    rerender(<SpiritMessageCodeBlock code={code} language="ts" isIncomplete codePlugin={plugin} />);
    expect(lineOneColor()).toBe("#0000ff");
    expect(container.querySelector("code")?.textContent).toBe(code);
  }
  expect(getHighlightCalls()).toBe(1);

  // Advancing past the throttle window fires one trailing highlight for the latest code.
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(getHighlightCalls()).toBe(2);
  expect(pending).toHaveLength(1);
  const staleCallback = pending.shift()!;

  // Completing the fence triggers an immediate final highlight without waiting for throttle.
  const finalCode = `${code}\nconst done = true;`;
  rerender(
    <SpiritMessageCodeBlock
      code={finalCode}
      language="ts"
      isIncomplete={false}
      codePlugin={plugin}
    />,
  );
  expect(getHighlightCalls()).toBe(3);
  expect(pending).toHaveLength(1);
  const newestCallback = pending.shift()!;

  act(() => {
    newestCallback.resolve();
  });
  expect(lineOneColor()).toBe("#0000ff");
  expect(container.querySelector("code")?.textContent).toBe(finalCode);

  // An older in-flight callback resolving late must not overwrite the newer highlight.
  act(() => {
    staleCallback.resolve();
  });
  expect(lineOneColor()).toBe("#0000ff");
  expect(container.querySelector("code")?.textContent).toBe(finalCode);
});

test("SpiritMessageCodeBlock keeps default themes stable when StreamdownContext omits shikiTheme", () => {
  const { plugin, pending, getHighlightCalls } = createControlledCodePlugin();
  const contextValue = {
    shikiTheme: undefined,
    controls: false,
    isAnimating: false,
    lineNumbers: false,
    mode: "streaming" as const,
    mermaid: undefined,
    linkSafety: { enabled: false },
  } as unknown as React.ContextType<typeof StreamdownContext>;

  const { rerender } = render(
    <StreamdownContext.Provider value={contextValue}>
      <SpiritMessageCodeBlock
        code="const x = 1;"
        language="ts"
        isIncomplete={false}
        codePlugin={plugin}
      />
    </StreamdownContext.Provider>,
  );
  expect(getHighlightCalls()).toBe(1);
  act(() => {
    pending.shift()!.resolve();
  });

  // Unrelated re-render with the same code and undefined shikiTheme must not re-run highlight.
  rerender(
    <StreamdownContext.Provider value={{ ...contextValue }}>
      <SpiritMessageCodeBlock
        code="const x = 1;"
        language="ts"
        isIncomplete={false}
        codePlugin={plugin}
      />
    </StreamdownContext.Provider>,
  );
  expect(getHighlightCalls()).toBe(1);
});

test("mergeStreamingHighlightResult appends suffix tokens cleanly and renderHighlightToken preserves static classes", () => {
  const base: TokensResult = {
    tokens: [[{ content: "const x", color: "#0000ff", htmlStyle: {}, offset: 0 }]],
  };
  const merged = mergeStreamingHighlightResult(base, "const x", "const x = 1;\nconst y = 2;");
  expect(merged).not.toBeNull();
  expect(merged!.tokens).toHaveLength(2);
  expect(merged!.tokens[0]).toHaveLength(2);
  expect(merged!.tokens[0]![0]!.color).toBe("#0000ff");
  expect(merged!.tokens[0]![1]!.content).toBe(" = 1;");
  expect(merged!.tokens[1]![0]!.content).toBe("const y = 2;");
  expect(mergeStreamingHighlightResult(base, "const x", "let z = 3;")).toBeNull();

  const plainEl = renderHighlightToken(
    { content: "foo", color: "#111", htmlStyle: {}, offset: 0 },
    0,
  );
  const bgEl = renderHighlightToken(
    { content: "bar", color: "#111", bgColor: "#ff0", htmlStyle: {}, offset: 0 },
    1,
  );
  expect(plainEl.props.className).toBe(
    "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]",
  );
  expect(bgEl.props.className).toBe(
    "text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))] bg-[var(--sdm-tbg)] dark:bg-[var(--shiki-dark-bg,var(--sdm-tbg))]",
  );
});
