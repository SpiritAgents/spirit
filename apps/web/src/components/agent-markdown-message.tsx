import { memo } from "react";

import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { AgentInlineLink } from "@/components/agent-inline-link";
import {
  SpiritStreamdownMarkdown,
  type SpiritStreamdownMarkdownProps,
} from "@/components/spirit-streamdown-markdown";

export type AgentMarkdownMessageProps = Pick<
  SpiritStreamdownMarkdownProps,
  | "content"
  | "className"
  | "tone"
  | "size"
  | "allowHtml"
  | "streaming"
  | "readManagedImagePreviewDataUrl"
  | "readManagedVideoPreviewUrl"
  | "readLocalImagePreviewDataUrl"
  | "readLocalVideoPreviewUrl"
  | "localImageBaseDir"
  | "localImageAllowedRootDir"
>;

function AgentMarkdownMessageImpl(props: AgentMarkdownMessageProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  return (
    <SpiritStreamdownMarkdown
      {...props}
      fadeStreamedText={!prefersReducedMotion}
      linkComponent={AgentInlineLink}
    />
  );
}

/**
 * Markdown rendering is a pure function of props (content string + stable callbacks); during
 * multi-turn streaming, each poll re-renders the entire conversation list, and re-running
 * streamdown + shiki highlighting for unchanged messages is extremely expensive. A shallow props
 * comparison to skip them is enough.
 */
export const AgentMarkdownMessage = memo(AgentMarkdownMessageImpl);
