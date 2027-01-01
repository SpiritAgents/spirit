import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { BundledLanguage, TokensResult } from "shiki";
import {
  CodeBlockContainer,
  StreamdownContext,
  type CodeHighlighterPlugin,
  type CustomRendererProps,
} from "streamdown";

import { ScrollArea } from "../scroll-area.js";
import {
  mergeStreamingHighlightResult,
  plainHighlightLine,
  renderHighlightedCodeBody,
  trimTrailingNewlines,
} from "./spirit-message-code-highlight.js";
import { withUncachedShikiHighlight } from "./spirit-shiki-code-plugin.js";
import { SPIRIT_SHIKI_PLUS_THEMES } from "./spirit-shiki-themes.js";

type ShikiThemePair = NonNullable<Parameters<CodeHighlighterPlugin["highlight"]>[0]["themes"]>;
type ShikiThemeEntry = ShikiThemePair[number];

const DEFAULT_SHIKI_THEMES: ShikiThemePair = [...SPIRIT_SHIKI_PLUS_THEMES];
const STREAMING_HIGHLIGHT_THROTTLE_MS = 120;

export type SpiritMessageCodeBlockProps = CustomRendererProps & {
  codePlugin: CodeHighlighterPlugin;
};

type HighlightState = {
  input: string;
  language: BundledLanguage;
  themeLight: ShikiThemeEntry;
  themeDark: ShikiThemeEntry;
  value: TokensResult;
};

type CommittedHighlightRequest = {
  codePlugin: CodeHighlighterPlugin;
  language: BundledLanguage;
  themeLight: ShikiThemeEntry;
  themeDark: ShikiThemeEntry;
  code: string;
};

function resolveHighlightLanguage(
  codePlugin: CodeHighlighterPlugin,
  language: string,
): BundledLanguage | null {
  const normalized = language.trim();
  if (!normalized) {
    return null;
  }
  if (codePlugin.supportsLanguage(normalized as BundledLanguage)) {
    return normalized as BundledLanguage;
  }
  return null;
}

const HighlightedCodeBody = memo(function HighlightedCodeBody({
  result,
}: {
  result: TokensResult;
}) {
  return renderHighlightedCodeBody(result);
});

function completedPlainPrefix(code: string): string | null {
  // Scan forward so a very long final line stays as cheap to search as a plain split.
  let end = -1;
  for (let i = code.indexOf("\n"); i >= 0; i = code.indexOf("\n", i + 1)) {
    end = i;
  }
  // A leading newline completes one empty line, distinct from no completed lines.
  return end < 0 ? null : code.slice(0, end);
}

export const SpiritMessageCodeBlock = memo(function SpiritMessageCodeBlock({
  code,
  language,
  isIncomplete,
  codePlugin,
}: SpiritMessageCodeBlockProps) {
  const { shikiTheme } = useContext(StreamdownContext);
  const themeLight = shikiTheme?.[0] ?? DEFAULT_SHIKI_THEMES[0];
  const themeDark = shikiTheme?.[1] ?? DEFAULT_SHIKI_THEMES[1];
  const themes = useMemo<ShikiThemePair>(
    () =>
      shikiTheme && shikiTheme[0] === themeLight && shikiTheme[1] === themeDark
        ? shikiTheme
        : themeLight === DEFAULT_SHIKI_THEMES[0] && themeDark === DEFAULT_SHIKI_THEMES[1]
          ? DEFAULT_SHIKI_THEMES
          : [themeLight, themeDark],
    [shikiTheme, themeDark, themeLight],
  );
  const resolvedLanguage = resolveHighlightLanguage(codePlugin, language);
  const normalizedCode = useMemo(() => trimTrailingNewlines(code), [code]);
  const [result, setResult] = useState<HighlightState | null>(null);
  const lastHighlightAtRef = useRef<number | null>(null);
  const lastCommittedRef = useRef<CommittedHighlightRequest | null>(null);

  useEffect(() => {
    if (!resolvedLanguage) {
      return;
    }

    const lastCommitted = lastCommittedRef.current;
    if (
      lastCommitted &&
      lastCommitted.codePlugin === codePlugin &&
      lastCommitted.language === resolvedLanguage &&
      lastCommitted.themeLight === themeLight &&
      lastCommitted.themeDark === themeDark &&
      lastCommitted.code === normalizedCode
    ) {
      return;
    }

    let cancelled = false;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;

    const applyHighlight = (highlighted: TokensResult) => {
      if (cancelled) {
        return;
      }
      lastCommittedRef.current = {
        codePlugin,
        language: resolvedLanguage,
        themeLight,
        themeDark,
        code: normalizedCode,
      };
      setResult({
        input: normalizedCode,
        language: resolvedLanguage,
        themeLight,
        themeDark,
        value: highlighted,
      });
    };

    const runHighlight = () => {
      if (cancelled) {
        return;
      }
      lastHighlightAtRef.current = performance.now();
      const invokeHighlight = () =>
        codePlugin.highlight(
          { code: normalizedCode, language: resolvedLanguage, themes },
          (highlighted) => {
            applyHighlight(highlighted as TokensResult);
          },
        );
      const syncResult = isIncomplete
        ? withUncachedShikiHighlight(invokeHighlight)
        : invokeHighlight();
      if (syncResult) {
        queueMicrotask(() => {
          applyHighlight(syncResult as TokensResult);
        });
      }
    };

    if (!isIncomplete) {
      runHighlight();
    } else {
      const elapsed =
        lastHighlightAtRef.current === null
          ? STREAMING_HIGHLIGHT_THROTTLE_MS
          : performance.now() - lastHighlightAtRef.current;
      if (elapsed >= STREAMING_HIGHLIGHT_THROTTLE_MS) {
        runHighlight();
      } else {
        throttleTimer = setTimeout(runHighlight, STREAMING_HIGHLIGHT_THROTTLE_MS - elapsed);
      }
    }

    return () => {
      cancelled = true;
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer);
      }
    };
  }, [codePlugin, isIncomplete, normalizedCode, resolvedLanguage, themeDark, themeLight, themes]);

  const highlighted = useMemo(() => {
    if (
      resolvedLanguage &&
      result &&
      result.language === resolvedLanguage &&
      result.themeLight === themeLight &&
      result.themeDark === themeDark
    ) {
      if (result.input === normalizedCode) {
        return result.value;
      }
      return mergeStreamingHighlightResult(result.value, result.input, normalizedCode);
    }
    return null;
  }, [normalizedCode, resolvedLanguage, result, themeDark, themeLight]);

  // Reuse completed lines as a group. Caching each line by value can keep a different
  // full source string alive behind every substring as the block grows.
  const prefix = highlighted ? null : completedPlainPrefix(normalizedCode);
  const prefixTokens = useMemo(() => prefix?.split("\n").map(plainHighlightLine) ?? [], [prefix]);
  const displayResult = useMemo(() => {
    if (highlighted) return highlighted;
    const tail = prefix === null ? normalizedCode : normalizedCode.slice(prefix.length + 1);
    return { tokens: [...prefixTokens, plainHighlightLine(tail)] };
  }, [highlighted, normalizedCode, prefix, prefixTokens]);

  return (
    <CodeBlockContainer isIncomplete={isIncomplete} language={language}>
      <ScrollArea dir="ltr" scrollbars="horizontal" overscroll="contain" className="w-full">
        <HighlightedCodeBody result={displayResult} />
      </ScrollArea>
    </CodeBlockContainer>
  );
});
