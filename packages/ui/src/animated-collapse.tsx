import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";

import { cn } from "./cn.js";
import { useCollapsibleChildMount } from "./hooks/use-collapsible-child-mount.js";

type AnimatedCollapseContextValue = {
  open: boolean;
  onOpenChange(nextOpen: boolean): void;
  contentId: string;
};

const AnimatedCollapseContext = createContext<AnimatedCollapseContextValue | null>(null);

function useAnimatedCollapseContext(component: string): AnimatedCollapseContextValue {
  const context = useContext(AnimatedCollapseContext);
  if (!context) {
    throw new Error(`${component} must be used within AnimatedCollapse`);
  }
  return context;
}

function AnimatedCollapse({
  open,
  defaultOpen,
  onOpenChange,
  className,
  children,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const isControlled = open !== undefined;
  const resolvedOpen = isControlled ? open : uncontrolledOpen;
  const contentId = useId();

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  const contextValue = useMemo<AnimatedCollapseContextValue>(
    () => ({
      open: resolvedOpen,
      onOpenChange: handleOpenChange,
      contentId,
    }),
    [contentId, handleOpenChange, resolvedOpen],
  );

  return (
    <AnimatedCollapseContext.Provider value={contextValue}>
      <div data-slot="animated-collapse" className={className}>
        {children}
      </div>
    </AnimatedCollapseContext.Provider>
  );
}

function AnimatedCollapseTrigger({
  className,
  children,
  onClick,
  ...props
}: ComponentProps<"button">) {
  const { open, onOpenChange, contentId } = useAnimatedCollapseContext("AnimatedCollapseTrigger");

  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={contentId}
      className={className}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          onOpenChange(!open);
        }
      }}
    >
      {children}
    </button>
  );
}

function AnimatedCollapseContent({
  className,
  keepMounted = false,
  children,
}: {
  className?: string;
  /** Keep children mounted in the DOM while collapsed (e.g. live iframes whose state must survive collapse/expand). */
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const { open, contentId } = useAnimatedCollapseContext("AnimatedCollapseContent");
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  /** Mounted already open: skip the first expand animation (settings return / app restart). */
  const [allowAnimation, setAllowAnimation] = useState(!open);
  const [hasOpened, setHasOpened] = useState(open);
  const [previousOpen, setPreviousOpen] = useState(open);
  // After the expand animation ends, remove the animation class and hand the height back to layout
  // (auto). fill-mode:forwards would pin the height permanently to var(--…-content-height); from
  // then on, nested collapsing-card animations could only chase the variable via RO writes every
  // frame — lagging and subject to the RO loop limit, with measured row heights showing jagged steps.
  // Once settled, height is content-driven and nested animations propagate in the same frame through
  // pure layout.
  const [expandSettled, setExpandSettled] = useState(open);
  const [collapseSettled, setCollapseSettled] = useState(!open);
  // A toggle that lands while the previous animation is still running must not restart from
  // the keyframes' fixed ends: the content would first jump to fully open (or fully closed).
  // The interrupted animation stays applied for one render so the height and opacity it has
  // reached can be measured, and the opposite animation then starts from them.
  const [handoffPending, setHandoffPending] = useState(false);
  const [handoff, setHandoff] = useState<{ height: number; opacity: number } | null>(null);
  const collapsibleMounted = useCollapsibleChildMount(open);
  const mounted = keepMounted || collapsibleMounted;

  if (previousOpen !== open) {
    setPreviousOpen(open);
    setHandoffPending(
      allowAnimation && hasOpened && !(previousOpen ? expandSettled : collapseSettled),
    );
    setAllowAnimation(true);
    setExpandSettled(false);
    setCollapseSettled(false);
  }
  if (open && !hasOpened) {
    setHasOpened(true);
  }
  const shouldAnimate = allowAnimation && hasOpened;
  /** The direction whose animation is applied: still the interrupted one while measuring. */
  const animatedOpen = handoffPending ? !open : open;

  const previousStyleOpenRef = useRef(open);

  useLayoutEffect(() => {
    const openChanged = previousStyleOpenRef.current !== open;
    previousStyleOpenRef.current = open;
    if (!openChanged) {
      return;
    }
    const outer = outerRef.current;
    if (!outer) {
      return;
    }
    outer.style.removeProperty("height");
    outer.style.removeProperty("opacity");
    outer.style.removeProperty("animation");
  }, [open]);

  const isSettledOpen = open && expandSettled;
  const isSettledClosed = !open && (!shouldAnimate || collapseSettled);
  const trackHeight = mounted && !isSettledOpen && !isSettledClosed;

  useLayoutEffect(() => {
    if (!trackHeight) {
      return;
    }
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) {
      return;
    }

    const syncHeight = () => {
      outer.style.setProperty("--spirit-collapsible-content-height", `${inner.scrollHeight}px`);
    };

    syncHeight();

    const observer = new ResizeObserver(() => {
      syncHeight();
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [trackHeight]);

  useLayoutEffect(() => {
    if (!handoffPending) {
      return;
    }
    const outer = outerRef.current;
    setHandoff(
      outer
        ? {
            height: outer.getBoundingClientRect().height,
            opacity: Number(getComputedStyle(outer).opacity),
          }
        : null,
    );
    setHandoffPending(false);
  }, [handoffPending]);

  if (!mounted) {
    return (
      <div
        ref={outerRef}
        id={contentId}
        data-slot="animated-collapse-content"
        data-state="closed"
        className="h-0 overflow-hidden opacity-0"
        style={{ "--spirit-collapsible-content-height": "0px" } as CSSProperties}
      />
    );
  }

  return (
    <div
      ref={outerRef}
      id={contentId}
      data-slot="animated-collapse-content"
      data-state={open ? "open" : "closed"}
      inert={!open}
      aria-hidden={!open}
      onAnimationEnd={(event) => {
        if (event.target !== outerRef.current) {
          return;
        }
        if (open) {
          setExpandSettled(true);
        } else {
          setCollapseSettled(true);
        }
        setHandoff(null);
      }}
      className={cn(
        "overflow-hidden",
        // The fill mode holds whichever state the element is in: an interrupted animation
        // that has just finished must still be measured at its end, not at `height: auto`.
        shouldAnimate &&
          animatedOpen &&
          !expandSettled &&
          "animate-spirit-collapsible-down data-[state]:[animation-fill-mode:forwards]",
        shouldAnimate &&
          !animatedOpen &&
          !collapseSettled &&
          "animate-spirit-collapsible-up data-[state]:[animation-fill-mode:forwards]",
        !open && (!shouldAnimate || collapseSettled) && "h-0 opacity-0",
        className,
      )}
      style={
        !open && (!shouldAnimate || collapseSettled)
          ? ({ "--spirit-collapsible-content-height": "0px" } as CSSProperties)
          : handoff
            ? ({
                "--spirit-collapsible-from-height": `${handoff.height}px`,
                "--spirit-collapsible-from-opacity": String(handoff.opacity),
              } as CSSProperties)
            : undefined
      }
    >
      <div ref={innerRef}>{children}</div>
    </div>
  );
}

export { AnimatedCollapse, AnimatedCollapseContent, AnimatedCollapseTrigger };
