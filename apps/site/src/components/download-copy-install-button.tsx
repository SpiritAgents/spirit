import { Check } from "@spiritagent/icons/check";
import { Copy } from "@spiritagent/icons/copy";
import {
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@spiritagent/ui/button";
import { useI18n } from "@/i18n/provider";
import { horizontalEdgeFadeMaskStyle } from "@/lib/mask-styles";
import {
  resolveSpiritCliInstallCommand,
  SPIRIT_CLI_INSTALL_CURL,
} from "@/lib/spirit-cli-install-command";
import { cn } from "@spiritagent/ui/cn";

const BUTTON_CLASSNAME =
  "relative h-9 max-w-full cursor-pointer rounded-full border border-foreground/12 bg-primary px-4 font-mono text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const EDGE_EPSILON_PX = 1;
const MASK_FADE_MS = 150;
/** Right edge fades slower so the fade-out keeps pace with the scroll's ease-out tail. */
const MASK_FADE_RIGHT_MS = 600;
/** Reading pace: slow enough to scan the command, not a flourish. */
const SCROLL_MS_PER_PX = 28;
const SCROLL_MIN_MS = 1400;
const SCROLL_MAX_MS = 3200;
/** Fraction of the run that stays linear before the ease-out tail. */
const SCROLL_LINEAR_PORTION = 0.6;

/**
 * Linear start, eased stop: constant speed `2/(1+a)` for the first `a` of the run,
 * then a quadratic ease-out tail that decelerates to a dead stop. Position and
 * velocity both match at the joint (C1-continuous), so the bend is invisible.
 */
function scrollEaseLinearOut(t: number): number {
  const a = SCROLL_LINEAR_PORTION;
  if (t <= a) {
    return (2 / (1 + a)) * t;
  }
  const c = 1 / (1 - a * a);
  return 1 - c * (1 - t) * (1 - t);
}

type DownloadCopyInstallButtonProps = {
  className?: string;
  command?: string;
};

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollDurationMs(distancePx: number): number {
  return Math.min(
    SCROLL_MAX_MS,
    Math.max(SCROLL_MIN_MS, Math.round(distancePx * SCROLL_MS_PER_PX)),
  );
}

export function DownloadCopyInstallButton({
  className,
  command: commandOverride,
}: DownloadCopyInstallButtonProps) {
  const { messages } = useI18n();
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const autoCommand = useSyncExternalStore(
    () => () => {},
    resolveSpiritCliInstallCommand,
    () => SPIRIT_CLI_INSTALL_CURL,
  );
  const command = commandOverride ?? autoCommand;
  const copied = copiedCommand === command;

  const [overflowPx, setOverflowPx] = useState(0);
  const [offsetPx, setOffsetPx] = useState(0);
  const [maskAnimated, setMaskAnimated] = useState(false);

  const viewportRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const offsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const isHoveredRef = useRef(false);
  const isFocusedRef = useRef(false);
  const previousCommandRef = useRef(command);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopiedCommand(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const text = textRef.current;
    if (!viewport || !text) {
      return;
    }

    const measure = () => {
      const next = Math.max(0, text.scrollWidth - viewport.clientWidth);
      setOverflowPx(next);
      if (offsetRef.current > next) {
        offsetRef.current = next;
        viewport.scrollLeft = next;
        setOffsetPx(next);
      }
    };

    const commandChanged = previousCommandRef.current !== command;
    previousCommandRef.current = command;
    if (commandChanged) {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      viewport.scrollLeft = 0;
      offsetRef.current = 0;
      setOffsetPx(0);
      setMaskAnimated(false);
      measure();
    }
    void document.fonts.ready.then(measure);

    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(text);
    return () => observer.disconnect();
  }, [command]);

  useEffect(() => {
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const stopScrollAnimation = () => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const setOffsetImmediate = (value: number) => {
    offsetRef.current = value;
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = value;
    }
    setOffsetPx(value);
  };

  const animateOffsetTo = (target: number, durationMs: number) => {
    stopScrollAnimation();
    const start = offsetRef.current;
    const delta = target - start;
    if (Math.abs(delta) < EDGE_EPSILON_PX || durationMs <= 0) {
      setOffsetImmediate(target);
      return;
    }

    const startedAt = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - startedAt) / durationMs);
      const next = start + delta * scrollEaseLinearOut(t);
      setOffsetImmediate(next);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
        return;
      }
      rafRef.current = null;
      setOffsetImmediate(target);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const startReveal = () => {
    if (overflowPx <= EDGE_EPSILON_PX) {
      return;
    }
    setMaskAnimated(true);
    if (prefersReducedMotion()) {
      setOffsetImmediate(overflowPx);
      return;
    }
    animateOffsetTo(overflowPx, scrollDurationMs(overflowPx));
  };

  const resetReveal = () => {
    stopScrollAnimation();
    setMaskAnimated(false);
    setOffsetImmediate(0);
  };

  const handlePointerEnter = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch") {
      return;
    }
    isHoveredRef.current = true;
    startReveal();
  };

  const handlePointerLeave = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch") {
      return;
    }
    isHoveredRef.current = false;
    if (!isFocusedRef.current) {
      resetReveal();
    }
  };

  const handleFocus = () => {
    isFocusedRef.current = true;
    startReveal();
  };

  const handleBlur = () => {
    isFocusedRef.current = false;
    if (!isHoveredRef.current) {
      resetReveal();
    }
  };

  const handleViewportScroll = () => {
    const viewport = viewportRef.current;
    if (!viewport || rafRef.current != null) {
      return;
    }
    const current = viewport.scrollLeft;
    if (Math.abs(current - offsetRef.current) >= 0.5) {
      offsetRef.current = current;
      setOffsetPx(current);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedCommand(command);
    } catch {
      // Fallback for restricted clipboard contexts.
      const textarea = document.createElement("textarea");
      textarea.value = command;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      const copiedWithExecCommand = document.execCommand("copy");
      document.body.removeChild(textarea);
      if (copiedWithExecCommand) {
        setCopiedCommand(command);
      }
    }
  };

  const showLeftMask = offsetPx > EDGE_EPSILON_PX;
  const showRightMask = overflowPx - offsetPx > EDGE_EPSILON_PX;

  return (
    <div className="inline-flex max-w-full min-w-0 items-center">
      <Button
        type="button"
        size="sm"
        className={cn(BUTTON_CLASSNAME, className)}
        aria-label={`${messages.download.copyInstall}: ${command}`}
        title={command}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={() => {
          void handleCopy();
        }}
      >
        <span
          aria-hidden={copied}
          className={cn("inline-flex min-w-0 items-center gap-1.5", copied && "invisible")}
        >
          <Copy className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
          <span
            ref={viewportRef}
            tabIndex={-1}
            onScroll={handleViewportScroll}
            className="min-w-0 touch-pan-x overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={horizontalEdgeFadeMaskStyle(showLeftMask, showRightMask, {
              animate: maskAnimated,
              durationMs: MASK_FADE_MS,
              rightDurationMs: MASK_FADE_RIGHT_MS,
            })}
          >
            <span ref={textRef} className="inline-block whitespace-nowrap">
              {command}
            </span>
          </span>
        </span>
        <span
          aria-hidden={!copied}
          className={cn(
            "pointer-events-none absolute inset-0 inline-flex items-center justify-center gap-1.5 font-sans",
            !copied && "invisible",
          )}
        >
          <Check className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
          <span>{messages.download.copied}</span>
        </span>
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? messages.download.copied : ""}
      </span>
    </div>
  );
}
