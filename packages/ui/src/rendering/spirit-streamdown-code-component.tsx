import {
  createContext,
  createElement,
  isValidElement,
  useContext,
  type ComponentType,
  type ReactNode,
} from "react";
import type { Element } from "hast";
import type { CodeHighlighterPlugin } from "streamdown";
import { useIsCodeFenceIncomplete } from "streamdown";

import { MarkdownMermaidBlock } from "./markdown-mermaid-block.js";
import { SpiritMessageCodeBlock } from "./spirit-message-code-block.js";

/**
 * Propagates resolved dark mode directly to fenced Mermaid blocks without placing
 * `resolvedDark` in Streamdown's `components` memo, keeping markdown component identities
 * stable across Light/Dark theme toggles.
 */
export const MarkdownThemeContext = createContext<boolean>(false);

const FENCE_LANGUAGE_PATTERN = /language-([^\s]+)/;

function extractFenceCode(children: ReactNode): string {
  if (
    isValidElement(children) &&
    children.props &&
    typeof children.props === "object" &&
    "children" in children.props &&
    typeof children.props.children === "string"
  ) {
    return children.props.children;
  }
  if (typeof children === "string") {
    return children;
  }
  return "";
}

function extractFenceLanguage(className?: string): string {
  const match = className?.match(FENCE_LANGUAGE_PATTERN);
  return match?.[1] ?? "";
}

type StreamdownCodeProps = {
  node?: Element;
  className?: string;
  children?: ReactNode;
  "data-block"?: boolean;
};

function ThemedMarkdownMermaidBlock({
  code,
  language,
  isIncomplete,
}: {
  code: string;
  language: string;
  isIncomplete: boolean;
}) {
  const resolvedDark = useContext(MarkdownThemeContext);
  return (
    <MarkdownMermaidBlock
      code={code}
      language={language}
      isIncomplete={isIncomplete}
      resolvedDark={resolvedDark}
    />
  );
}

/**
 * Overrides Streamdown block code: passing only inlineCode leaves block on the built-in handler, so components.code must be passed to intercept fenced blocks uniformly.
 */
export function createSpiritStreamdownCodeComponent(
  codePlugin: CodeHighlighterPlugin,
  inlineCode: ComponentType<StreamdownCodeProps>,
  enableMermaid = true,
): ComponentType<StreamdownCodeProps> {
  return function SpiritStreamdownCode(props: StreamdownCodeProps) {
    const isIncomplete = useIsCodeFenceIncomplete();
    const isInline = !("data-block" in props);
    if (isInline) {
      return createElement(inlineCode, props);
    }

    const language = extractFenceLanguage(props.className);
    const code = extractFenceCode(props.children);

    if (enableMermaid && language === "mermaid") {
      return (
        <ThemedMarkdownMermaidBlock code={code} language={language} isIncomplete={isIncomplete} />
      );
    }

    return (
      <SpiritMessageCodeBlock
        code={code}
        language={language}
        isIncomplete={isIncomplete}
        codePlugin={codePlugin}
      />
    );
  };
}
