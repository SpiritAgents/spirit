import { useEffect, useMemo, useState } from "react";
import type { BundledLanguage, TokensResult } from "shiki";

import {
  plainHighlightResult,
  renderHighlightedCodeLines,
  trimTrailingNewlines,
} from "@/lib/spirit-message-code-highlight";
import { spiritShikiCodePlugin } from "@/lib/spirit-shiki-code-plugin";
import { SPIRIT_SHIKI_PLUS_THEMES } from "@/lib/spirit-shiki-themes";
import { cn } from "@/lib/utils";

const SHIKI_HIGHLIGHT_THEMES = [...SPIRIT_SHIKI_PLUS_THEMES] as ["light-plus", "dark-plus"];

function useShikiToolCodeHighlight(code: string, language: BundledLanguage): TokensResult {
  const normalizedCode = useMemo(() => trimTrailingNewlines(code), [code]);
  const plainResult = useMemo(() => plainHighlightResult(normalizedCode), [normalizedCode]);
  const requestKey = `${language}\u0000${normalizedCode}`;
  const [highlighted, setHighlighted] = useState<{ key: string; result: TokensResult }>({
    key: requestKey,
    result: plainResult,
  });
  const supportsLanguage = spiritShikiCodePlugin.supportsLanguage(language);

  useEffect(() => {
    if (!supportsLanguage) {
      return;
    }

    const syncResult = spiritShikiCodePlugin.highlight(
      { code: normalizedCode, language, themes: SHIKI_HIGHLIGHT_THEMES },
      (highlighted) => {
        setHighlighted({ key: requestKey, result: highlighted as TokensResult });
      },
    );
    if (syncResult) {
      queueMicrotask(() => {
        setHighlighted({ key: requestKey, result: syncResult as TokensResult });
      });
    }
  }, [normalizedCode, requestKey, supportsLanguage, language]);

  return highlighted.key === requestKey ? highlighted.result : plainResult;
}

export function ShellToolCommandHighlight({ command }: { command: string }) {
  const result = useShikiToolCodeHighlight(command, "shell");
  return (
    <pre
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

/** Code Mode execute input: same command-card treatment as shell, JavaScript language, no prompt prefix. */
export function ExecuteToolCodeHighlight({ code }: { code: string }) {
  const result = useShikiToolCodeHighlight(code, "javascript");
  return (
    <pre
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

/** MCP tool_call approval arguments: same command-card treatment as shell, JSON language, no prompt prefix. */
export function JsonToolArgumentsHighlight({ argumentsJson }: { argumentsJson: string }) {
  const result = useShikiToolCodeHighlight(argumentsJson, "json");
  return (
    <pre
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
