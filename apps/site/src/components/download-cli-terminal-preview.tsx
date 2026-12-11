import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { product } from "@spiritagent/product";

import { useI18n } from "@/i18n/provider";
import { cn } from "@spiritagent/ui/cn";

/**
 * Inline mono — site `pre { font-family: var(--font-sans) }` overrides Tailwind `font-mono`.
 */
const CLI_MONO_STYLE = {
  fontFamily:
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  fontVariantLigatures: "none",
} as const;

/** Exact 5x10 Braille dot mark from apps/cli/src/ui/conversation.rs `EMPTY_STATE_GLYPH_LINES`. */
const EMPTY_STATE_GLYPH_LINES = ["⣷⣦⣤⣀", "⢸⣿⣿⣿⣿⣶⣤⣄⡀", "⢸⣿⣿⡿⠛⠛⠛⠉⠉⠁", "⠈⣿⡿⠁", " ⡟"] as const;

const EMPTY_STATE_GLYPH_TEXT = EMPTY_STATE_GLYPH_LINES.join("\n");

const CLI_VERSION = process.env.NEXT_PUBLIC_SPIRIT_VERSION ?? "";

const CELL_PROBE_LENGTH = 40;
const CELL_PROBE_TEXT = "─".repeat(CELL_PROBE_LENGTH);
const DEFAULT_INPUT_INNER_WIDTH = 36;
const MIN_INPUT_INNER_WIDTH = 12;

/** Rounded composer border without inlaid mode title — matches BorderType::Rounded in apps/cli. */
function buildCliComposerLines(innerWidth: number): {
  top: string;
  trailingSpaces: string;
  bottom: string;
} {
  const safeWidth = Math.max(1, innerWidth);
  return {
    top: `╭${"─".repeat(safeWidth)}╮`,
    trailingSpaces: " ".repeat(Math.max(0, safeWidth - 1)),
    bottom: `╰${"─".repeat(safeWidth)}╯`,
  };
}

type DownloadCliTerminalPreviewProps = {
  className?: string;
};

/**
 * Static CLI empty-session preview: centered Spirit Braille glyph + bold product name
 * and muted version above a bottom-pinned rounded composer box and status footer.
 */
export function DownloadCliTerminalPreview({ className }: DownloadCliTerminalPreviewProps) {
  const { messages } = useI18n();
  const copy = messages.download;

  const inputRowRef = useRef<HTMLDivElement>(null);
  const cellProbeRef = useRef<HTMLSpanElement>(null);
  const [inputInnerWidth, setInputInnerWidth] = useState(DEFAULT_INPUT_INNER_WIDTH);

  const composerLines = useMemo(() => buildCliComposerLines(inputInnerWidth), [inputInnerWidth]);

  useLayoutEffect(() => {
    const inputRow = inputRowRef.current;
    const cellProbe = cellProbeRef.current;
    if (!inputRow || !cellProbe) {
      return;
    }

    const sync = () => {
      const probeWidth = cellProbe.getBoundingClientRect().width;
      if (probeWidth <= 0) {
        return;
      }
      const cellWidth = probeWidth / CELL_PROBE_LENGTH;
      const { paddingLeft, paddingRight } = window.getComputedStyle(inputRow);
      const contentWidth =
        inputRow.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const fitInnerWidth = Math.floor(contentWidth / cellWidth) - 2;
      setInputInnerWidth(Math.max(MIN_INPUT_INNER_WIDTH, fitInnerWidth));
    };

    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(inputRow);
    observer.observe(cellProbe);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={cn(
        "notranslate relative flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-foreground/12 bg-background shadow-[0_18px_48px_-12px_rgba(0,0,0,0.18)] dark:border-white/12 dark:bg-[#0a0a0a] dark:shadow-[0_18px_48px_rgba(0,0,0,0.55)]",
        className,
      )}
      translate="no"
      aria-hidden
      style={CLI_MONO_STYLE}
    >
      {/* Hidden monospace width probe — drives whole-cell composer width reflow. */}
      <span
        ref={cellProbeRef}
        className="pointer-events-none absolute top-0 left-0 -z-10 text-[10px] leading-none whitespace-pre opacity-0"
        style={CLI_MONO_STYLE}
        aria-hidden
        translate="no"
      >
        {CELL_PROBE_TEXT}
      </span>

      {/* Empty-session viewport: centered Spirit Braille logo + bold product name and muted version. */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-3 pt-2">
        <pre
          translate="no"
          className="m-0 text-left text-[11px] leading-[1.05] tracking-normal whitespace-pre text-foreground"
          style={CLI_MONO_STYLE}
        >
          {EMPTY_STATE_GLYPH_TEXT}
        </pre>
        <div className="mt-[1em] text-[10px] leading-none whitespace-pre">
          <span className="font-bold text-foreground">{product.name}</span>
          {CLI_VERSION ? <span className="text-foreground/45">{` ${CLI_VERSION}`}</span> : null}
        </div>
      </div>

      {/* Bottom composer: rounded border without inlaid mode title + status footer. */}
      <div ref={inputRowRef} className="shrink-0 overflow-hidden px-2.5 pt-1 pb-2">
        <pre
          translate="no"
          className="m-0 text-[10px] leading-none tracking-normal whitespace-pre text-foreground/55"
          style={CLI_MONO_STYLE}
        >
          {composerLines.top}
          {"\n"}
          {"│"}
          <span className="animate-pulse text-foreground">█</span>
          {composerLines.trailingSpaces}
          {"│"}
          {"\n"}
          {composerLines.bottom}
        </pre>
        <div
          translate="yes"
          className="mt-1 overflow-hidden text-[8px] leading-tight whitespace-pre text-foreground/35"
        >
          {copy.cliFooter}
        </div>
      </div>
    </div>
  );
}
