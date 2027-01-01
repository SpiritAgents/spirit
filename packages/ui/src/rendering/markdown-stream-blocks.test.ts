import { parseMarkdownIntoBlocks } from "streamdown";
import { describe, expect, it } from "vitest";

import { createStreamBlockParser } from "./markdown-stream-blocks.js";

const MIXED_DOCUMENT = [
  "# Title",
  "",
  "Intro with **bold**, `code`, and a [link](https://example.com/a_b).",
  "",
  "1. first",
  "",
  "2. second",
  "   continued",
  "",
  "   nested paragraph",
  "",
  "10. tenth",
  "",
  "- bullet",
  "  - child",
  "",
  "Setext heading",
  "---",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "> quote",
  "continued",
  "",
  "```ts",
  "const blank = 1;",
  "",
  "- not a list $$",
  "```",
  "",
  "$$",
  "x + y",
  "",
  "z",
  "$$",
  "",
  "<details>",
  "",
  "Inside **html**.",
  "",
  "</details>",
  "",
  "    indented code",
  "",
  "Last paragraph.",
].join("\n");

function visibleBlocks(content: string): string[] {
  return parseMarkdownIntoBlocks(content).filter((block) => block.trim().length > 0);
}

describe("createStreamBlockParser", () => {
  it.each([1, 2, 7])("matches a full parse at every prefix in steps of %i", (step) => {
    const parser = createStreamBlockParser();
    for (let end = 0; end <= MIXED_DOCUMENT.length; end += step) {
      const content = MIXED_DOCUMENT.slice(0, end);
      expect(parser.parseComplete(content)).toEqual(visibleBlocks(content));
    }
  });

  it("repairs unfinished syntax only in the growing block", () => {
    const parser = createStreamBlockParser();
    expect(parser.parseStreaming("Stray **marker.\n\nNow **bold")).toEqual([
      "Stray **marker.\n\n".trimEnd(),
      "Now **bold**",
    ]);
    expect(parser.parseComplete("Stray **marker.\n\nNow **bold").at(-1)).toBe("Now **bold");
  });

  it("keeps block boundaries when the lexer normalizes line endings mid-stream", () => {
    const parser = createStreamBlockParser();
    let content = "First.\n\nSecond.\n\nThird.";
    for (const delta of ["", "\r", "\n\r\nFourth.", "\r\n\r\nFifth.", "\r\n\r\nMatch [^a-z]."]) {
      content += delta;
      expect(parser.parseComplete(content)).toEqual(visibleBlocks(content));
    }
  });

  it("leaves an open code fence verbatim", () => {
    const parser = createStreamBlockParser();
    expect(parser.parseStreaming("```js\nconst a = `x")).toEqual(["```js\nconst a = `x"]);
  });

  it("keeps blocks separate for bracket expressions and joins real footnotes", () => {
    const parser = createStreamBlockParser();
    const expression = "Match `[^a-z]` here.\n\nThen continue.";
    expect(parser.parseStreaming(expression)).toEqual(["Match `[^a-z]` here.", "Then continue."]);
    const footnotes = `${expression}\n\nNote[^1].\n\n[^1]: Definition`;
    expect(parser.parseStreaming(footnotes)).toEqual([footnotes]);
  });

  it("keeps definition examples inside fenced code independent of surrounding blocks", () => {
    const parser = createStreamBlockParser();
    const example = "```md\n[docs]: /guide\n```";
    const blocks = ["See [Guide][docs].", example, "More text."];
    expect(parser.parseStreaming(blocks.join("\n\n"))).toEqual(blocks);
  });

  it("preserves duplicate source definitions and repairs only the growing paragraph", () => {
    const parser = createStreamBlockParser();
    const defined = "Stray **marker.\n\n[Guide][docs]\n\n[docs]: /guide";
    expect(parser.parseStreaming(defined)).toEqual([defined]);
    const duplicate = `${defined}\n\n[docs]: /other\n\nNow **bold`;
    expect(parser.parseStreaming(duplicate)).toEqual([`${duplicate}**`]);
    expect(parser.parseComplete(duplicate)).toEqual([duplicate]);
    expect(parser.parseStreaming("New text.\n\nMore.")).toEqual(["New text.", "More."]);
  });

  it("reparses when earlier content is rewritten", () => {
    const parser = createStreamBlockParser();
    parser.parseStreaming("A.\n\nB.\n\nC.");
    expect(parser.parseStreaming("Z.\n\nB.\n\nC. D")).toEqual(["Z.", "B.", "C. D"]);
  });
});
