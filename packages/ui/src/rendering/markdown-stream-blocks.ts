import remend from "remend";
import { parseMarkdownIntoBlocks } from "streamdown";

const FENCED_CODE_START = /^[ \t]{0,3}(?:`{3,}|~{3,})/;
// Link and footnote definitions share the same opener. Leave label normalization,
// destination parsing and duplicate resolution to the document's Markdown parser.
const REFERENCE_DEFINITION =
  /^ {0,3}(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*\[(?:[^[\]\\]|\\.){1,999}\]:/m;
const FOOTNOTE_OPENER = /\[\^/g;
/** Same length as `[^`, so block offsets in the masked text also apply to the original text. */
const FOOTNOTE_OPENER_MASK = "[\u0001";

type StreamBlockCache = {
  content: string;
  /** Every lexed block, including blank separators, so the growing tail can be reassembled. */
  blocks: readonly string[];
  /** False when the lexer dropped or rewrote source text, which makes offsets unreliable. */
  contiguous: boolean;
  hasDefinitions: boolean;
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

function hasReferenceDefinition(block: string): boolean {
  return block.includes("]:") && !isFencedCodeBlock(block) && REFERENCE_DEFINITION.test(block);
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
    content.length > cache.content.length &&
    content.startsWith(cache.content);
  let kept: readonly string[] = [];
  let tail = content;
  if (canResume) {
    const resumeIndex = resumeBlockIndex(cache.blocks);
    if (resumeIndex > 0) {
      kept = cache.blocks.slice(0, resumeIndex);
      // Slicing each block from a new full message can keep every historical source alive.
      // Reassemble only the unsettled blocks and the new text before handing them to the lexer.
      const pending = cache.blocks.slice(resumeIndex);
      pending.push(content.slice(cache.content.length));
      tail = pending.join("");
    }
  }

  const { blocks, contiguous } = lexBlocks(tail);
  if (!contiguous && kept.length > 0) {
    return parseIncrementally(null, content);
  }
  const hasDefinitions = (canResume && cache.hasDefinitions) || blocks.some(hasReferenceDefinition);
  return { content, blocks: [...kept, ...blocks], contiguous, hasDefinitions };
}

/**
 * Splits append-only Markdown into render blocks at a cost proportional to the unfinished tail
 * instead of the whole message.
 */
export function createStreamBlockParser(): StreamBlockParser {
  // Only ever derived from the content it is stored with, so a discarded render cannot corrupt it.
  let cache: StreamBlockCache | null = null;
  let initialTailIndex: number | null = null;

  const parse = (content: string, streaming: boolean): string[] => {
    cache = parseIncrementally(cache, content);
    // A late definition can resolve references in any cached block. Keep the original source
    // together because the block lexer can discard duplicate definitions.
    const visible = cache.hasDefinitions
      ? [content]
      : cache.blocks.filter((block) => !isBlank(block));
    initialTailIndex ??= Math.max(0, visible.length - 1);
    const tail = cache.hasDefinitions ? cache.blocks.at(-1) : visible.at(-1);
    if (!streaming || !tail || isFencedCodeBlock(tail)) {
      return visible;
    }
    if (!cache.hasDefinitions) {
      visible[visible.length - 1] = remend(tail);
    } else if (content.endsWith(tail) && !REFERENCE_DEFINITION.test(tail)) {
      // Repair only the tail. Closing an earlier unmatched delimiter at the end of the
      // document could append characters to a link destination.
      visible[0] = content.slice(0, -tail.length) + remend(tail);
    }
    return visible;
  };

  return {
    parseComplete: (content) => parse(content, false),
    parseStreaming: (content) => parse(content, true),
    initialTailIndex: () => initialTailIndex ?? 0,
  };
}
