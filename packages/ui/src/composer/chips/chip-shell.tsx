import {
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { pointerMovedBeyondChipNavigateThreshold } from "./chip-navigate-threshold.js";

import { COMPOSER_CHIP_ICON_SIZE_PX } from "../composer-inline-chip-styles.js";
import { cn } from "../../cn.js";

export type ChipShellProps = {
  className?: string;
  title?: string;
  "aria-label"?: string;
  navigable?: boolean;
  onNavigate?: (() => void) | undefined;
  /** Disable in message bubbles to keep the spacer's U+3000 out of selection.toString(). */
  trailingSpacer?: boolean;
  "data-chip-kind"?: string;
  "data-element-chip"?: string;
  "data-element-id"?: string;
  "data-element-tag"?: string;
  "data-element-html"?: string;
  "data-element-url"?: string;
  children: ReactNode;
};

// Keep the chip inline and selectable so the native selection tint matches adjacent text.
// The shell handles clicks across the icon, label, and padding.
export function ChipShell({
  className,
  title,
  "aria-label": ariaLabel,
  navigable = false,
  onNavigate,
  trailingSpacer = true,
  "data-chip-kind": chipKind,
  "data-element-chip": elementChip,
  "data-element-id": elementId,
  "data-element-tag": elementTag,
  "data-element-html": elementHtml,
  "data-element-url": elementUrl,
  children,
}: ChipShellProps) {
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);

  const handlePointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (!navigable || event.button !== 0) {
      return;
    }
    pointerOriginRef.current = { x: event.clientX, y: event.clientY };
  };

  const handleClick = (event: MouseEvent<HTMLSpanElement>) => {
    if (!navigable) {
      return;
    }
    event.stopPropagation();
    const origin = pointerOriginRef.current;
    pointerOriginRef.current = null;
    if (!onNavigate) {
      return;
    }
    if (origin) {
      if (pointerMovedBeyondChipNavigateThreshold(origin, { x: event.clientX, y: event.clientY })) {
        return;
      }
    } else if (event.detail !== 0) {
      // Ignore mouseup clicks whose pointerdown started outside the chip (e.g. text selection).
      return;
    }
    onNavigate();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (
      !navigable ||
      !onNavigate ||
      event.repeat ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onNavigate();
    }
  };

  return (
    <span
      contentEditable={false}
      data-spirit-chip="true"
      {...(navigable
        ? {
            "data-chip-navigable": "",
            role: "button",
            tabIndex: trailingSpacer ? undefined : 0,
            "aria-label": ariaLabel,
          }
        : {})}
      data-chip-kind={chipKind}
      data-element-chip={elementChip}
      data-element-id={elementId}
      data-element-tag={elementTag}
      data-element-html={elementHtml}
      data-element-url={elementUrl}
      className={cn(
        className,
        navigable && "outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
      )}
      title={title}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {children}
      {trailingSpacer ? <ChipTrailingSpacer /> : null}
    </span>
  );
}

export function ChipLabel({
  dir,
  children,
}: {
  dir?: "ltr" | "rtl" | "auto" | undefined;
  children: ReactNode;
}) {
  return (
    <span data-chip-label="" dir={dir}>
      {children}
    </span>
  );
}

// Only iconless chips need this spacer. Stacking it with ChipIcon shifts the icon baseline.
export function ChipLeadingSpacer() {
  return (
    <span
      aria-hidden="true"
      data-chip-leading-spacer="true"
      className="text-transparent"
      style={{
        lineHeight: 0,
        letterSpacing: "calc(var(--chip-pad, 0px) + var(--chip-mx, 0px) - 1em)",
        marginInlineStart: "calc(-1 * (var(--chip-pad, 0px) + var(--chip-mx, 0px)))",
      }}
    >
      {CHIP_ICON_SPACER_GLYPH}
    </span>
  );
}

// The spacers use the 1em advance of U+3000 to paint native selection over empty space.
const CHIP_ICON_SPACER_GLYPH = String.fromCodePoint(0x3000);

// Chromium leaves padding and margins unhighlighted. Cover exactly that width to avoid
// a gap or a dark overlap with adjacent text. The negative margin preserves chip width.
function ChipTrailingSpacer() {
  return (
    <span
      aria-hidden="true"
      data-chip-trailing-spacer="true"
      className="text-transparent"
      style={{
        lineHeight: 0,
        letterSpacing: "calc(var(--chip-pad, 0px) - 1em + var(--chip-mx, 0px))",
        marginInlineEnd: "calc(-1 * (var(--chip-pad, 0px) + var(--chip-mx, 0px)))",
      }}
    >
      {CHIP_ICON_SPACER_GLYPH}
    </span>
  );
}

// Chromium skips inline SVG when painting selection. Position the icon over a transparent
// text spacer that spans the leading margin and padding, the 1em icon, and the 4px label gap.
// Letter spacing widens the highlight without increasing its height or shifting the line.
export function ChipIcon({
  className,
  children,
}: {
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        data-chip-icon-spacer="true"
        className="text-transparent"
        style={{
          lineHeight: 0,
          letterSpacing: "calc(var(--chip-pad, 0px) + var(--chip-mx, 0px) + 4px)",
          marginInlineStart: "calc(-1 * (var(--chip-pad, 0px) + var(--chip-mx, 0px)))",
        }}
      >
        {CHIP_ICON_SPACER_GLYPH}
      </span>
      <span
        data-chip-icon-slot="true"
        className={cn(
          "relative inline-flex h-[1em] w-[1em] shrink-0 items-center justify-center",
          className,
        )}
        style={{
          marginInlineStart: "calc(-1em - 4px)",
          marginInlineEnd: "4px",
          // A slight downward offset centers the icon against the label in Chromium.
          verticalAlign: "-0.75px",
        }}
      >
        {children}
      </span>
    </>
  );
}

export function ChipIconSvg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <ChipIcon className={className}>
      <svg
        viewBox="0 0 24 24"
        width={COMPOSER_CHIP_ICON_SIZE_PX}
        height={COMPOSER_CHIP_ICON_SIZE_PX}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {children}
      </svg>
    </ChipIcon>
  );
}
