import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
} from "react";
import { math } from "@streamdown/math";
import { Streamdown, type BlockProps } from "streamdown";

import type { ReadManagedImagePreviewDataUrl } from "./markdown-image.js";
import type { ReadManagedVideoPreviewUrl } from "./markdown-video.js";
import type { ReadLocalImagePreview, ReadLocalVideoPreview } from "./media-types.js";
import { useWorkspaceMarkdownLinkClick } from "./workspace-markdown-link-context.js";
import {
  createMarkdownMessageComponents,
  MarkdownStreamingContext,
  markdownMessageRootClassName,
  type MarkdownLinkComponentProps,
  type MarkdownSize,
  type MarkdownTone,
} from "./markdown-message-components.js";
import { createSpiritRemarkPluginsForStreamdown } from "./markdown-remark-plugins.js";
import { streamdownRehypePlugins } from "./markdown-streamdown-plugins.js";
import { streamdownUrlTransform } from "./markdown-url-transform.js";
import { createSpiritStreamdownCodeComponent } from "./spirit-streamdown-code-component.js";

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
  BlockComponent?: ComponentType<BlockProps>;
  isAnimating?: boolean;
  animated?: ComponentProps<typeof Streamdown>["animated"];
  linkComponent?: ComponentType<MarkdownLinkComponentProps>;
  enableMermaid?: boolean;
  enableMath?: boolean;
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
    matches(next: string): boolean {
      return committed === next;
    },
    commit(next: string) {
      committed = next;
    },
  };
}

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
  BlockComponent,
  isAnimating = false,
  animated = false,
  linkComponent,
  enableMermaid = true,
  enableMath = true,
}: SpiritStreamdownMarkdownProps) {
  const onMarkdownLinkClick = useWorkspaceMarkdownLinkClick();

  // Keep Streamdown in per-block mode once an instance has streamed so finishing a stream
  // (`streaming: true -> false`) does not switch Streamdown from block list to monolithic static
  // rendering and unmount/remount code blocks and Mermaid diagrams.
  const [streamingLatch] = useState(() => createStreamingLatch(streaming));
  const streamdownMode = streamingLatch.isActive(streaming) ? "streaming" : "static";
  useLayoutEffect(() => {
    streamingLatch.commit(streaming);
  }, [streaming, streamingLatch]);

  // In Streamdown's block mode, block state updates inside an effect/transition when `content`
  // changes. If `content` also changed on the same render that `streaming` flipped `true -> false`,
  // defer flipping link streaming context to the same transition so link previews fetch the final
  // URL rather than the previous commit's partial URL.
  const [committedContentTracker] = useState(() => createCommittedContentTracker(content));
  const [settledFinalContent, setSettledFinalContent] = useState<string | null>(null);
  const deferLinkStreamingEnd =
    streamdownMode === "streaming" &&
    !streaming &&
    !committedContentTracker.matches(content) &&
    settledFinalContent !== content;

  useLayoutEffect(() => {
    committedContentTracker.commit(content);
  }, [committedContentTracker, content]);

  useEffect(() => {
    if (!deferLinkStreamingEnd) {
      return;
    }
    startTransition(() => {
      setSettledFinalContent(content);
    });
  }, [content, deferLinkStreamingEnd]);

  const linkStreaming = streaming || deferLinkStreamingEnd;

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
      code: createSpiritStreamdownCodeComponent(
        spiritStreamdownCodePlugin,
        inlineCode,
        resolvedDark,
        enableMermaid,
      ),
    };
  }, [
    allowHtml,
    enableMermaid,
    localImageAllowedRootDir,
    localImageBaseDir,
    onMarkdownLinkClick,
    readLocalImagePreviewDataUrl,
    readLocalVideoPreviewUrl,
    readManagedImagePreviewDataUrl,
    readManagedVideoPreviewUrl,
    resolvedDark,
    size,
    tone,
    linkComponent,
  ]);

  return (
    <div data-spirit-markdown-root data-spirit-selectable="text" className="min-w-0">
      <MarkdownStreamingContext.Provider value={linkStreaming}>
        <Streamdown
          className={markdownMessageRootClassName(tone, className, size)}
          mode={streamdownMode}
          plugins={streamdownPlugins}
          remarkPlugins={remarkPlugins}
          components={components}
          urlTransform={streamdownUrlTransform}
          rehypePlugins={streamdownRehypePlugins}
          controls={spiritStreamdownControls}
          lineNumbers={false}
          parseIncompleteMarkdown={streaming}
          isAnimating={isAnimating}
          animated={animated}
          BlockComponent={BlockComponent}
        >
          {content}
        </Streamdown>
      </MarkdownStreamingContext.Provider>
    </div>
  );
}
