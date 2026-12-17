/** @vitest-environment jsdom */

import { act } from "react";
import type { TokensResult } from "shiki";
import type { CodeHighlighterPlugin } from "streamdown";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { SpiritMessageCodeBlock } from "./spirit-message-code-block.js";

function createControlledAsyncCodePlugin() {
  const pending: Array<{ code: string; resolve: () => void }> = [];

  const plugin: CodeHighlighterPlugin = {
    name: "shiki",
    type: "code-highlighter",
    supportsLanguage: (lang) => lang === "ts" || lang === "typescript",
    getSupportedLanguages: () => ["ts", "typescript"],
    getThemes: () => ["light-plus", "dark-plus"],
    highlight({ code }, callback) {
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
  };
}

describe("SpiritMessageCodeBlock streaming throttle", () => {
  it("throttles rapid streaming deltas even while the initial async highlight is still pending", () => {
    vi.useFakeTimers();
    const { plugin, pending } = createControlledAsyncCodePlugin();

    const highlight = vi.spyOn(plugin, "highlight");
    const host = render(
      <SpiritMessageCodeBlock code="const a = 1;" language="ts" isIncomplete codePlugin={plugin} />,
    );
    expect(pending).toHaveLength(1);
    const initialPending = pending[0]!;

    let code = "const a = 1;";
    for (let i = 2; i <= 5; i += 1) {
      act(() => {
        vi.advanceTimersByTime(15);
      });
      code += `\nconst v${i} = ${i};`;
      render(<SpiritMessageCodeBlock code={code} language="ts" isIncomplete codePlugin={plugin} />);
    }

    expect(pending).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(pending).toHaveLength(2);
    expect(pending[1]!.code).toBe(code);

    act(() => {
      initialPending.resolve();
    });
    const firstTokenColor = () =>
      (host.querySelector("code span span") as HTMLElement | null)?.style.getPropertyValue(
        "--sdm-c",
      );
    expect(firstTokenColor()).not.toBe("#0000ff");

    act(() => {
      pending[1]!.resolve();
    });
    expect(firstTokenColor()).toBe("#0000ff");
    expect(host.querySelector("code")?.textContent).toBe(code);

    const finalCode = `${code}\nconst done = true;`;
    render(
      <SpiritMessageCodeBlock
        code={finalCode}
        language="ts"
        isIncomplete={false}
        codePlugin={plugin}
      />,
    );
    expect(highlight).toHaveBeenCalledTimes(3);
    expect(pending[2]!.code).toBe(finalCode);
  });
});
