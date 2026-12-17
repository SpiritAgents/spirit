"use client";

import { CodeBlock } from "@spiritagent/ui/code-block";
import type { ComponentProps, ReactNode } from "react";

import { useI18n } from "@/i18n/provider";

type MdxPreProps = Omit<ComponentProps<"figure">, "children"> & {
  title?: string;
  icon?: unknown;
  keepBackground?: boolean;
  allowCopy?: boolean | "true" | "false";
  viewportProps?: unknown;
  Actions?: unknown;
  children?: ReactNode;
};

/**
 * Adapts Fumadocs MDX `pre` props to the shared `@spiritagent/ui/code-block`
 * primitive, intentionally dropping language icons and localizing copy labels.
 */
export function SiteMdxCodeBlock({
  title,
  icon: _ignoredIcon,
  keepBackground: _ignoredKeepBackground,
  viewportProps: _ignoredViewportProps,
  Actions: _ignoredActions,
  allowCopy = true,
  children,
  ...props
}: MdxPreProps) {
  const { messages } = useI18n();

  return (
    <CodeBlock
      title={title}
      allowCopy={allowCopy}
      copyLabel={messages.docs.copyCode}
      copiedLabel={messages.docs.copiedCode}
      {...props}
    >
      {children}
    </CodeBlock>
  );
}
