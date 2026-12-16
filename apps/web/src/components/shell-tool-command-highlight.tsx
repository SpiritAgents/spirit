import { useEffect, useMemo, useState } from "react";
import type { BundledLanguage, TokensResult } from "shiki";

import {
  plainHighlightResult,
  renderHighlightedCodeLines,
  trimTrailingNewlines,
} from "@spiritagent/ui/rendering/spirit-message-code-highlight";
import { spiritShikiCodePlugin } from "@spiritagent/ui/rendering/spirit-shiki-code-plugin";
import { SPIRIT_SHIKI_PLUS_THEMES } from "@spiritagent/ui/rendering/spirit-shiki-themes";
import { cn } from "@spiritagent/ui/cn";

const SHIKI_HIGHLIGHT_THEMES = [...SPIRIT_SHIKI_PLUS_THEMES] as ["light-plus", "dark-plus"];
const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const highlightedTokensCache = new Map<string, TokensResult>();

function setCachedHighlight(key: string, result: TokensResult): void {
  highlightedTokensCache.delete(key);
  highlightedTokensCache.set(key, result);
  if (highlightedTokensCache.size > MAX_HIGHLIGHT_CACHE_ENTRIES) {
    const oldest = highlightedTokensCache.keys().next().value;
    if (oldest !== undefined) {
      highlightedTokensCache.delete(oldest);
    }
  }
}

function useShikiToolCodeHighlight(code: string, language: BundledLanguage): TokensResult {
  const normalizedCode = useMemo(() => trimTrailingNewlines(code), [code]);
  const plainResult = useMemo(() => plainHighlightResult(normalizedCode), [normalizedCode]);
  const requestKey = `${language}\u0000${normalizedCode}`;
  const cachedResult = highlightedTokensCache.get(requestKey);
  const [highlighted, setHighlighted] = useState<{ key: string; result: TokensResult } | null>(
    null,
  );
  const supportsLanguage = spiritShikiCodePlugin.supportsLanguage(language);

  useEffect(() => {
    if (!supportsLanguage || cachedResult) {
      return;
    }

    let cancelled = false;

    const commit = (result: TokensResult) => {
      setCachedHighlight(requestKey, result);
      if (!cancelled) {
        setHighlighted({ key: requestKey, result });
      }
    };

    const syncResult = spiritShikiCodePlugin.highlight(
      { code: normalizedCode, language, themes: SHIKI_HIGHLIGHT_THEMES },
      (highlightedResult) => {
        commit(highlightedResult as TokensResult);
      },
    );
    if (syncResult) {
      commit(syncResult as TokensResult);
    }

    return () => {
      cancelled = true;
    };
  }, [cachedResult, normalizedCode, requestKey, supportsLanguage, language]);

  if (cachedResult) {
    return cachedResult;
  }
  return highlighted?.key === requestKey ? highlighted.result : plainResult;
}

export function ShellToolCommandHighlight({ command }: { command: string }) {
  const result = useShikiToolCodeHighlight(command, "shell");
  return (
    <pre
      dir="ltr"
      data-spirit-selectable="text"
      className={cn(
        "min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed",
        "bg-transparent p-0 text-muted-foreground",
      )}
    >
      <code>
        <span className="select-none text-muted-foreground/75">$ </span>
        {renderHighlightedCodeLines(result)}
      </code>
    </pre>
  );
}

/** MCP tool_call approval arguments: same command-card treatment as shell, JSON language, no prompt prefix. */
export function JsonToolArgumentsHighlight({ argumentsJson }: { argumentsJson: string }) {
  const result = useShikiToolCodeHighlight(argumentsJson, "json");
  return (
    <pre
      dir="ltr"
      data-spirit-selectable="text"
      className={cn(
        "min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed",
        "bg-transparent p-0 text-muted-foreground",
      )}
    >
      <code>{renderHighlightedCodeLines(result)}</code>
    </pre>
  );
}
