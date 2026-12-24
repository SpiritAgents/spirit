import {
  createContext,
  createElement,
  memo,
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
} from "react";
import { math } from "@streamdown/math";
import { Block, detectTextDirection, Streamdown, type BlockProps } from "streamdown";

import { DirectionProvider, useDirection } from "../direction.js";

import type { ReadManagedImagePreviewDataUrl } from "./markdown-image.js";
import type { ReadManagedVideoPreviewUrl } from "./markdown-video.js";
import type { ReadLocalImagePreview, ReadLocalVideoPreview } from "./media-types.js";
import { useWorkspaceMarkdownLinkClick } from "./workspace-markdown-link-context.js";
import {
  createMarkdownMessageComponents,
  MarkdownBlockDirectionContext,
  MarkdownCompletedUrlsContext,
  MarkdownStreamingContext,
  markdownMessageRootClassName,
  type MarkdownLinkComponentProps,
  type MarkdownSize,
  type MarkdownTone,
} from "./markdown-message-components.js";
import { createCompletedMarkdownUrlsScanner } from "./markdown-completed-urls.js";
import { createSpiritRemarkPluginsForStreamdown } from "./markdown-remark-plugins.js";
import { createStreamBlockParser } from "./markdown-stream-blocks.js";
import {
  StreamFadeBlock,
  StreamFadeInitialTailContext,
  streamFadeComponents,
} from "./markdown-stream-fade.js";
import { streamdownRehypePlugins } from "./markdown-streamdown-plugins.js";
import { streamdownUrlTransform } from "./markdown-url-transform.js";
import {
  createSpiritStreamdownCodeComponent,
  MarkdownThemeContext,
} from "./spirit-streamdown-code-component.js";

const streamdownMathPlugin = math;

import { spiritShikiCodePlugin } from "./spirit-shiki-code-plugin.js";

const spiritStreamdownCodePlugin = spiritShikiCodePlugin;

export const spiritStreamdownControls = {
  code: { copy: false, download: false },
  mermaid: { copy: false, download: false, fullscreen: false, panZoom: true },
  table: { copy: true, download: true, fullscreen: true },
} as const;

export type SpiritStreamdownMarkdownProps = {
  resolvedDark: boolean;
  content: string;
  streaming?: boolean;
  className?: string;
  tone?: MarkdownTone;
  size?: MarkdownSize;
  allowHtml?: boolean;
  singleLineBreaks?: boolean;
  readManagedImagePreviewDataUrl?: ReadManagedImagePreviewDataUrl;
  readManagedVideoPreviewUrl?: ReadManagedVideoPreviewUrl;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
  /**
   * Fades in text as it streams. Keep the value stable for the lifetime of a message: changing it
   * remounts every block. Requires `rendering/markdown-stream-fade.css`.
   */
  fadeStreamedText?: boolean;
  linkComponent?: ComponentType<MarkdownLinkComponentProps>;
  enableMermaid?: boolean;
  enableMath?: boolean;
  dir?: ComponentProps<typeof Streamdown>["dir"];
};

function createStreamingLatch(initialStreaming: boolean) {
  let latched = initialStreaming;
  return {
    isActive(streaming: boolean): boolean {
      return streaming || latched;
    },
    commit(streaming: boolean) {
      if (streaming) {
        latched = true;
      }
    },
  };
}

function createCommittedContentTracker(initialContent: string) {
  let committed = initialContent;
  return {
    hasChanged(content: string): boolean {
      return committed !== content;
    },
    commit(content: string) {
      committed = content;
    },
  };
}

const StreamdownBlockComponentContext = createContext<ComponentType<BlockProps>>(Block);

/** Memoized so a delta re-renders only the blocks it changed, not every block of a long message. */
const DirectionAwareStreamdownBlock = memo(function DirectionAwareStreamdownBlock(
  props: BlockProps,
) {
  const inheritedDir = useDirection();
  const innerBlock = useContext(StreamdownBlockComponentContext);
  // Strip `dir` before handing off to Streamdown's Block so it does not wrap each block in a
  // `<div dir="..." style="display: contents">` shell, which collapses inter-block margins by
  // making every block its own `:first-child` and `:last-child`. Instead, forward the resolved
  // direction directly to primitives and markdown block elements via context.
  const { dir: blockDir, ...blockProps } = props;
  return (
    <DirectionProvider dir={blockDir ?? inheritedDir}>
      <MarkdownBlockDirectionContext.Provider value={blockDir}>
        {createElement(innerBlock, blockProps)}
      </MarkdownBlockDirectionContext.Provider>
    </DirectionProvider>
  );
});

export function SpiritStreamdownMarkdown({
  resolvedDark,
  content,
  streaming = false,
  className,
  tone = "default",
  size = "default",
  allowHtml = false,
  singleLineBreaks = true,
  readManagedImagePreviewDataUrl,
  readManagedVideoPreviewUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
  fadeStreamedText = false,
  linkComponent,
  enableMermaid = true,
  enableMath = true,
  dir = "auto",
}: SpiritStreamdownMarkdownProps) {
  const onMarkdownLinkClick = useWorkspaceMarkdownLinkClick();
  const inheritedDir = useDirection();

  // Keep Streamdown in per-block mode once an instance has streamed so finishing a stream
  // (`streaming: true -> false`) does not switch Streamdown from block list to monolithic static
  // rendering and unmount/remount code blocks and Mermaid diagrams.
  const [streamingLatch] = useState(() => createStreamingLatch(streaming));
  const [contentTracker] = useState(() => createCommittedContentTracker(content));
  const [completedUrlsScanner] = useState(() => createCompletedMarkdownUrlsScanner());
  const [blockParser] = useState(createStreamBlockParser);
  const streamdownMode = streamingLatch.isActive(streaming) ? "streaming" : "static";
  useLayoutEffect(() => {
    streamingLatch.commit(streaming);
    contentTracker.commit(content);
  }, [content, contentTracker, streaming, streamingLatch]);

  // In Streamdown's block mode, block state updates inside an effect/transition when `content`
  // changes. If `content` also changed on the same render that `streaming` flipped `true -> false`,
  // defer flipping link streaming context to the same transition so link previews fetch the final
  // URL rather than the previous commit's partial URL. Guarding on `!streaming` avoids calling
  // `setState` during render on every streaming token delta.
  const [pendingFinalContent, setPendingFinalContent] = useState<string | null>(null);
  const contentChangedSinceCommit = contentTracker.hasChanged(content);
  if (streamdownMode === "streaming" && !streaming && contentChangedSinceCommit) {
    if (pendingFinalContent !== content) {
      setPendingFinalContent(content);
    }
  } else if ((streaming || streamdownMode !== "streaming") && pendingFinalContent !== null) {
    setPendingFinalContent(null);
  }
  const deferLinkStreamingEnd = pendingFinalContent !== null && pendingFinalContent === content;

  useEffect(() => {
    if (pendingFinalContent === null) {
      return;
    }
    startTransition(() => {
      setPendingFinalContent((current) => (current === pendingFinalContent ? null : current));
    });
  }, [pendingFinalContent]);

  const linkStreaming = streaming || deferLinkStreamingEnd;
  const completedUrlsKey = linkStreaming ? completedUrlsScanner.getKey(content) : "";
  const completedUrls = useMemo(
    () => (completedUrlsKey ? new Set(completedUrlsKey.split("\u0000")) : null),
    [completedUrlsKey],
  );

  const streamdownPlugins = useMemo(
    () => ({
      code: spiritStreamdownCodePlugin,
      ...(enableMath ? { math: streamdownMathPlugin } : {}),
    }),
    [enableMath],
  );

  const remarkPlugins = useMemo(
    () => createSpiritRemarkPluginsForStreamdown({ singleLineBreaks }),
    [singleLineBreaks],
  );

  const components = useMemo(() => {
    const {
      pre: _pre,
      code: inlineCode,
      ...rest
    } = createMarkdownMessageComponents(
      readManagedImagePreviewDataUrl,
      tone,
      readManagedVideoPreviewUrl,
      onMarkdownLinkClick,
      size,
      allowHtml,
      readLocalImagePreviewDataUrl,
      localImageBaseDir,
      localImageAllowedRootDir,
      readLocalVideoPreviewUrl,
      linkComponent,
    );
    return {
      ...rest,
      ...(fadeStreamedText ? streamFadeComponents : {}),
      code: createSpiritStreamdownCodeComponent(
        spiritStreamdownCodePlugin,
        inlineCode,
        enableMermaid,
      ),
    };
  }, [
    allowHtml,
    enableMermaid,
    fadeStreamedText,
    localImageAllowedRootDir,
    localImageBaseDir,
    onMarkdownLinkClick,
    readLocalImagePreviewDataUrl,
    readLocalVideoPreviewUrl,
    readManagedImagePreviewDataUrl,
    readManagedVideoPreviewUrl,
    size,
    tone,
    linkComponent,
  ]);

  const resolvedStaticDir =
    streamdownMode === "static" ? (dir === "auto" ? detectTextDirection(content) : dir) : undefined;

  return (
    <div data-spirit-markdown-root data-spirit-selectable="text" className="min-w-0">
      <MarkdownThemeContext.Provider value={resolvedDark}>
        <MarkdownStreamingContext.Provider value={linkStreaming}>
          <MarkdownCompletedUrlsContext.Provider value={completedUrls}>
            <StreamdownBlockComponentContext.Provider
              value={fadeStreamedText ? StreamFadeBlock : Block}
            >
              <StreamFadeInitialTailContext.Provider value={blockParser.initialTailIndex}>
                <DirectionProvider dir={resolvedStaticDir ?? inheritedDir}>
                  <Streamdown
                    dir={dir}
                    className={markdownMessageRootClassName(tone, className, size)}
                    mode={streamdownMode}
                    plugins={streamdownPlugins}
                    remarkPlugins={remarkPlugins}
                    components={components}
                    urlTransform={streamdownUrlTransform}
                    rehypePlugins={streamdownRehypePlugins}
                    controls={spiritStreamdownControls}
                    lineNumbers={false}
                    // Streamdown would repair the entire message on every delta. The block parser
                    // repairs only the block that is still growing.
                    parseIncompleteMarkdown={false}
                    parseMarkdownIntoBlocksFn={
                      streaming ? blockParser.parseStreaming : blockParser.parseComplete
                    }
                    isAnimating={streaming}
                    BlockComponent={DirectionAwareStreamdownBlock}
                  >
                    {content}
                  </Streamdown>
                </DirectionProvider>
              </StreamFadeInitialTailContext.Provider>
            </StreamdownBlockComponentContext.Provider>
          </MarkdownCompletedUrlsContext.Provider>
        </MarkdownStreamingContext.Provider>
      </MarkdownThemeContext.Provider>
    </div>
  );
}
