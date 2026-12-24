import remend from "remend";
import { parseMarkdownIntoBlocks } from "streamdown";

const FENCED_CODE_START = /^[ \t]{0,3}(?:`{3,}|~{3,})/;
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[\w-]{1,200}\]:/m;
const FOOTNOTE_OPENER = /\[\^/g;
/** Same length as `[^`, so block offsets in the masked text also apply to the original text. */
const FOOTNOTE_OPENER_MASK = "[\u0001";

type StreamBlockCache = {
  content: string;
  /** Every lexed block, including blank separators, so offsets can be recovered from the end. */
  blocks: readonly string[];
  /** False when the lexer dropped or rewrote source text, which makes offsets unreliable. */
  contiguous: boolean;
  hasFootnotes: boolean;
};

export type StreamBlockParser = {
  /** Splits streaming content and closes unfinished syntax in the block that is still growing. */
  parseStreaming(content: string): string[];
  /** Splits finished content verbatim. */
  parseComplete(content: string): string[];
  /** Index of the last block in the first parse: earlier blocks predate this renderer. */
  initialTailIndex(): number;
};

export function isFencedCodeBlock(block: string): boolean {
  return FENCED_CODE_START.test(block);
}

function isBlank(block: string): boolean {
  return block.trim().length === 0;
}

/**
 * Streamdown keeps a whole document in one block once it sees `[^label]`, which also matches
 * ordinary code such as `[^a-z]`. Only a real footnote definition needs that treatment, so mask
 * the opener while lexing and slice the blocks back out of the original text.
 */
function lexBlocks(content: string): { blocks: string[]; contiguous: boolean } {
  const masked = content.replace(FOOTNOTE_OPENER, FOOTNOTE_OPENER_MASK);
  const maskedBlocks = parseMarkdownIntoBlocks(masked);
  if (maskedBlocks.join("") !== masked) {
    return { blocks: parseMarkdownIntoBlocks(content), contiguous: false };
  }
  let offset = 0;
  const blocks = maskedBlocks.map((block) => {
    const start = offset;
    offset += block.length;
    return content.slice(start, offset);
  });
  return { blocks, contiguous: true };
}

/**
 * Index of the second-to-last non-blank block. Appended text can still change the last block, and
 * the last block can merge into the one before it (a list item after a blank line). Anything
 * earlier is final.
 */
function resumeBlockIndex(blocks: readonly string[]): number {
  let remaining = 2;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (!isBlank(blocks[index]!)) {
      remaining -= 1;
      if (remaining === 0) {
        return index;
      }
    }
  }
  return 0;
}

function parseIncrementally(cache: StreamBlockCache | null, content: string): StreamBlockCache {
  if (cache?.content === content) {
    return cache;
  }
  const canResume =
    cache !== null &&
    cache.contiguous &&
    !cache.hasFootnotes &&
    content.length > cache.content.length &&
    content.startsWith(cache.content);
  let kept: readonly string[] = [];
  let resumeOffset = 0;
  if (canResume) {
    const resumeIndex = resumeBlockIndex(cache.blocks);
    kept = cache.blocks.slice(0, resumeIndex);
    resumeOffset = cache.content.length;
    for (let index = resumeIndex; index < cache.blocks.length; index += 1) {
      resumeOffset -= cache.blocks[index]!.length;
    }
  }

  const rest = content.slice(resumeOffset);
  if (FOOTNOTE_DEFINITION.test(rest)) {
    // References resolve only when they are rendered together with their definitions.
    return { content, blocks: [content], contiguous: true, hasFootnotes: true };
  }
  const { blocks, contiguous } = lexBlocks(rest);
  if (!contiguous && kept.length > 0) {
    return parseIncrementally(null, content);
  }
  return { content, blocks: [...kept, ...blocks], contiguous, hasFootnotes: false };
}

/**
 * Splits append-only Markdown into render blocks at a cost proportional to the unfinished tail
 * instead of the whole message.
 */
export function createStreamBlockParser(): StreamBlockParser {
  // Only ever derived from the content it is stored with, so a discarded render cannot corrupt it.
  let cache: StreamBlockCache | null = null;
  let initialTailIndex: number | null = null;

  const parse = (content: string): string[] => {
    cache = parseIncrementally(cache, content);
    const visible = cache.blocks.filter((block) => !isBlank(block));
    initialTailIndex ??= Math.max(0, visible.length - 1);
    return visible;
  };

  return {
    parseComplete: parse,
    parseStreaming(content) {
      const blocks = parse(content);
      const tail = blocks.at(-1);
      if (tail !== undefined && !isFencedCodeBlock(tail)) {
        blocks[blocks.length - 1] = remend(tail);
      }
      return blocks;
    },
    initialTailIndex: () => initialTailIndex ?? 0,
  };
}
