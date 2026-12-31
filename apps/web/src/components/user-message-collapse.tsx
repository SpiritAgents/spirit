import { ChevronDown } from "@spiritagent/icons/chevron-down";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { prefersReducedMotion } from "@/lib/reduce-motion";
import { cn } from "@spiritagent/ui/cn";
import { useAsyncBlockScrollAnchor } from "@spiritagent/ui/rendering";

const COLLAPSED_LINES = 12;
/** The trigger is one more line of text. Collapsed, it covers text; expanded, it follows the text. */
const TRIGGER_LINES = 1;
const FADE_PX = 72;

// The same curves as AnimatedCollapse (`--ease-collapsible-*` in the theme).
const EXPAND_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const COLLAPSE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";

// The mask is anchored to the moving bottom edge. Text never shows behind the trigger.
const MASK = `linear-gradient(to bottom, black calc(100% - ${TRIGGER_LINES}lh - ${FADE_PX}px), rgb(0 0 0 / var(--chrome-mask-bottom-alpha)) calc(100% - ${TRIGGER_LINES}lh), transparent calc(100% - ${TRIGGER_LINES}lh))`;

/** The list may measure the last frame slightly after the animation has ended. */
const TAIL_PAUSE_SLACK_MS = 60;

/**
 * Rows leave the DOM while scrolled away, so their expanded state is kept outside them. The text is
 * part of it, because a rewind gives the ids of removed messages to new ones.
 */
const expandedText = new Map<string, string>();

type Motion = { durationMs: number; easing: string; heightPx: number; labelPx: number };

function motionDuration(expanding: boolean, distancePx: number): number {
  if (prefersReducedMotion()) {
    return 0;
  }
  return expanding
    ? Math.min(480, Math.max(300, 240 + distancePx * 0.15))
    : Math.min(300, Math.max(240, 200 + distancePx * 0.1));
}

function linesHeight(frame: HTMLElement, lines: number): number {
  return Number.parseFloat(getComputedStyle(frame).lineHeight) * lines;
}

function collapsedHeight(frame: HTMLElement): number {
  return linesHeight(frame, COLLAPSED_LINES + TRIGGER_LINES);
}

function animateFrom(
  element: HTMLElement,
  property: "height" | "width",
  fromPx: number,
  { durationMs, easing }: Motion,
): void {
  const toPx = element.getBoundingClientRect()[property];
  element.animate([{ [property]: `${fromPx}px` }, { [property]: `${toPx}px` }], {
    duration: durationMs,
    easing,
  });
}

/** Limits a tall message to a few lines until the reader opens it. */
export function UserMessageCollapse({
  stateKey,
  text,
  children,
}: {
  stateKey: string;
  text: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const scrollAnchor = useAsyncBlockScrollAnchor();
  const frameRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(() => expandedText.get(stateKey) === text);
  const [overflows, setOverflows] = useState(false);
  const [motion, setMotion] = useState<Motion | null>(null);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const content = contentRef.current;
    if (!frame || !content) {
      return;
    }
    const measure = () => setOverflows(content.offsetHeight > collapsedHeight(frame) + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!motion?.durationMs || !frameRef.current || !labelRef.current) {
      return;
    }
    animateFrom(frameRef.current, "height", motion.heightPx, motion);
    animateFrom(labelRef.current, "width", motion.labelPx, motion);
  }, [motion]);

  const toggle = (next: boolean) => {
    const frame = frameRef.current;
    const content = contentRef.current;
    const label = labelRef.current;
    if (!frame || !content || !label) {
      return;
    }
    // A click during the animation continues from the size it has reached.
    const heightPx = frame.getBoundingClientRect().height;
    const labelPx = label.getBoundingClientRect().width;
    for (const animation of [...frame.getAnimations(), ...label.getAnimations()]) {
      animation.cancel();
    }
    const targetPx = next
      ? content.offsetHeight + linesHeight(frame, TRIGGER_LINES)
      : collapsedHeight(frame);
    const durationMs = motionDuration(next, Math.abs(targetPx - heightPx));
    setMotion({
      durationMs,
      easing: next ? EXPAND_EASING : COLLAPSE_EASING,
      heightPx,
      labelPx,
    });
    setExpanded(next);
    if (next) {
      expandedText.set(stateKey, text);
      scrollAnchor?.notifyAsyncBlockWillGrow(frame, durationMs + TAIL_PAUSE_SLACK_MS);
      return;
    }
    expandedText.delete(stateKey);
    // When the message starts above the viewport, the list scrolls along to hold the trigger still.
    scrollAnchor?.notifyAsyncBlockWillResize(frame);
  };

  const revealFocusedContent = (event: FocusEvent<HTMLElement>) => {
    const frame = frameRef.current;
    if (!frame || !overflows || expanded) {
      return;
    }
    const visibleBottom = frame.getBoundingClientRect().bottom - linesHeight(frame, TRIGGER_LINES);
    if (event.target.getBoundingClientRect().bottom > visibleBottom) {
      toggle(true);
    }
  };

  const durationMs = motion?.durationMs ?? 0;
  const transition: CSSProperties = {
    transitionDuration: `${durationMs}ms`,
    transitionTimingFunction: motion?.easing,
  };
  const limit = `${COLLAPSED_LINES + TRIGGER_LINES}lh`;
  // The limit applies before the first measurement, so a tall row never mounts at full height.
  const frameStyle = expanded ? undefined : overflows ? { height: limit } : { maxHeight: limit };
  const maskStyle = {
    "--chrome-mask-bottom-alpha": expanded ? "1" : "0",
    paddingBottom: `${TRIGGER_LINES}lh`,
    maskImage: MASK,
    WebkitMaskImage: MASK,
    // Opening, the fade stays until the bottom edge has almost arrived.
    transition: durationMs
      ? `--chrome-mask-bottom-alpha 150ms ${expanded ? durationMs / 2 : 0}ms`
      : undefined,
  } as CSSProperties;

  return (
    // The clip margin leaves room for the focus ring. The mask hides any text that reaches into it.
    <div
      ref={frameRef}
      className="grid grid-rows-[minmax(0,1fr)] overflow-clip [overflow-clip-margin:6px] text-sm leading-relaxed"
      style={frameStyle}
    >
      <div
        id={contentId}
        className="min-h-0 min-w-0 [grid-area:1/1]"
        style={overflows ? maskStyle : undefined}
        onFocus={revealFocusedContent}
      >
        <div ref={contentRef}>{children}</div>
      </div>
      {overflows ? (
        // In the same grid cell as the text, so a bubble with short lines is still wide enough. The
        // masked text is a stacking context, so the row needs `relative` to receive the pointer. Its
        // full width also covers chips that the mask hides.
        <div className="relative flex self-end select-none [grid-area:1/1]">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => toggle(!expanded)}
            className="-mx-1 flex cursor-pointer items-center gap-1 px-1 rounded-sm text-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <span ref={labelRef} className="spirit-text-crossfade relative whitespace-nowrap">
              {[false, true].map((label) => (
                <span
                  key={String(label)}
                  aria-hidden={label !== expanded}
                  className={cn(
                    "transition-opacity",
                    label === expanded ? "opacity-100" : "absolute start-0 opacity-0",
                  )}
                  style={transition}
                >
                  {label ? t("common.showLess") : t("common.seeMore")}
                </span>
              ))}
            </span>
            <ChevronDown
              className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-180")}
              style={transition}
              aria-hidden
              strokeWidth={1.75}
            />
          </button>
        </div>
      ) : null}
    </div>
  );
}
