import type { Element, ElementContent, Root, RootContent } from "hast";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { Block, type BlockProps } from "streamdown";

import { isFencedCodeBlock } from "./markdown-stream-blocks.js";

export const STREAM_FADE_DURATION_MS = 150;

const FADE_TAG_PREFIX = "stream-fade-";
/** More than the batches that can be fading at once at one batch per display frame. */
const FADE_TAG_COUNT = 64;
/** Rendered as a unit by their own components, or replaced wholesale as they grow. */
const UNFADED_TAGS = new Set(["pre", "svg", "math", "img", "picture", "video"]);
/** Low surrogates, joiners, variation selectors, and combining marks belong to the previous character. */
const CHARACTER_CONTINUATION = /[\uDC00-\uDFFF]|\u200D|\uFE0F|\p{M}/u;

type FadeBatch = { id: number; from: number; bornAt: number };
type FadeTimeline = { length: number; batches: readonly FadeBatch[] };

/**
 * Records text appended since the previous render as a new batch. Offsets count rendered text, not
 * Markdown source, so syntax such as link targets never hides new characters.
 */
export function advanceFadeTimeline(
  previous: FadeTimeline,
  length: number,
  now: number,
): FadeTimeline {
  const batches = previous.batches.filter(
    (batch) => now - batch.bornAt < STREAM_FADE_DURATION_MS && batch.from < length,
  );
  if (length > previous.length) {
    batches.push({
      id: (previous.batches.at(-1)?.id ?? -1) + 1,
      from: previous.length,
      bornAt: now,
    });
  }
  return { length, batches };
}

function isElement(node: RootContent | ElementContent): node is Element {
  return node.type === "element";
}

/** Inline code and formulas fade as a whole, because splitting them would break their layout. */
function isAtomic(node: Element): boolean {
  if (node.tagName === "code") {
    return true;
  }
  const className = node.properties.className;
  return (
    Array.isArray(className) && (className.includes("katex") || className.includes("katex-display"))
  );
}

function textLength(node: ElementContent): number {
  if (node.type === "text") {
    return node.value.length;
  }
  return isElement(node) ? node.children.reduce((total, child) => total + textLength(child), 0) : 0;
}

function fadeElement(batch: FadeBatch, child: ElementContent): Element {
  return {
    type: "element",
    // Sibling keys come from the tag name and its count. A tag per batch keeps each span mounted
    // while older batches ahead of it settle back into plain text.
    tagName: `${FADE_TAG_PREFIX}${batch.id % FADE_TAG_COUNT}`,
    properties: { bornAt: batch.bornAt },
    children: [child],
  };
}

function splitText(value: string, start: number, batches: readonly FadeBatch[]): ElementContent[] {
  const parts: ElementContent[] = [];
  let cursor = 0;
  let current: FadeBatch | undefined;
  const flush = (end: number) => {
    if (end <= cursor) {
      return;
    }
    const text: ElementContent = { type: "text", value: value.slice(cursor, end) };
    parts.push(current ? fadeElement(current, text) : text);
    cursor = end;
  };
  for (const batch of batches) {
    let cut = Math.min(value.length, Math.max(0, batch.from - start));
    while (cut > cursor && cut < value.length && CHARACTER_CONTINUATION.test(value[cut]!)) {
      cut -= 1;
    }
    flush(cut);
    current = batch;
  }
  flush(value.length);
  return parts;
}

/** Wraps fading text in place and returns the rendered text length up to the end of `parent`. */
function wrapFadingText(
  parent: Root | Element,
  start: number,
  batches: readonly FadeBatch[] | null,
): number {
  let offset = start;
  const children: (RootContent | ElementContent)[] = [];
  for (const child of parent.children) {
    if (child.type === "text" && child.value.trim()) {
      children.push(...(batches ? splitText(child.value, offset, batches) : [child]));
      offset += child.value.length;
    } else if (isElement(child) && isAtomic(child)) {
      const childStart = offset;
      const batch = batches?.findLast((entry) => entry.from <= childStart);
      children.push(batch ? fadeElement(batch, child) : child);
      offset += textLength(child);
    } else {
      if (isElement(child) && !UNFADED_TAGS.has(child.tagName)) {
        offset = wrapFadingText(child, offset, batches);
      }
      children.push(child);
    }
  }
  if (batches) {
    parent.children = children as typeof parent.children;
  }
  return offset;
}

let nextFadePluginId = 0;

function createStreamFade(textPredatesFade: boolean) {
  let committed: FadeTimeline = {
    length: textPredatesFade ? Number.POSITIVE_INFINITY : 0,
    batches: [],
  };
  let rendered = committed;
  const rehypePlugin = () => (tree: Root) => {
    const length = wrapFadingText(tree, 0, null);
    rendered = advanceFadeTimeline(committed, length, performance.now());
    if (rendered.batches.length > 0) {
      wrapFadingText(tree, 0, rendered.batches);
    }
  };
  // Streamdown caches processors by plugin function name.
  Object.defineProperty(rehypePlugin, "name", {
    value: `rehypeStreamFade$${nextFadePluginId++}`,
  });
  return {
    rehypePlugin,
    commit() {
      committed = rendered;
    },
  };
}

function StreamFadeSpan({ bornAt, children }: { bornAt: number; children?: ReactNode }) {
  const [delayMs] = useState(() => Math.min(0, bornAt - performance.now()));
  return (
    <span
      data-stream-fade=""
      style={{ animationDuration: `${STREAM_FADE_DURATION_MS}ms`, animationDelay: `${delayMs}ms` }}
    >
      {children}
    </span>
  );
}

function StreamFade({ node, children }: { node?: Element; children?: ReactNode }) {
  const bornAt = Number(node?.properties.bornAt);
  return (
    <StreamFadeSpan key={bornAt} bornAt={bornAt}>
      {children}
    </StreamFadeSpan>
  );
}

export const streamFadeComponents: Readonly<Record<string, ComponentType<{ node?: Element }>>> =
  Object.fromEntries(
    Array.from({ length: FADE_TAG_COUNT }, (_, slot) => [`${FADE_TAG_PREFIX}${slot}`, StreamFade]),
  );

/** Reports the last block that already existed when the message mounted. */
export const StreamFadeInitialTailContext = createContext<() => number>(() => 0);

/**
 * Fades in text as it is appended to a block. Each batch keeps its own span until its fade ends,
 * so later deltas and later blocks never cut it short. Idle blocks render without any wrappers.
 */
export function StreamFadeBlock(props: BlockProps) {
  const { content, index, rehypePlugins } = props;
  const initialTailIndex = useContext(StreamFadeInitialTailContext);
  const [predatesStream] = useState(() => index < initialTailIndex());
  const [fade] = useState(() => createStreamFade(predatesStream));
  const [settledContent, setSettledContent] = useState(predatesStream ? content : null);
  const settled = settledContent === content || isFencedCodeBlock(content);

  useLayoutEffect(() => {
    if (!settled) {
      fade.commit();
    }
  });

  useEffect(() => {
    if (settled) {
      return;
    }
    const timer = setTimeout(() => setSettledContent(content), STREAM_FADE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [content, settled]);

  const blockRehypePlugins = useMemo(
    () => (settled ? rehypePlugins : [...(rehypePlugins ?? []), fade.rehypePlugin]),
    [fade, rehypePlugins, settled],
  );

  return <Block {...props} rehypePlugins={blockRehypePlugins} />;
}
