import { useEffect, useMemo, useState } from "react";

import { LandingToolCardsConversation } from "@/components/landing-tool-cards-conversation";
import { useI18n } from "@/i18n/provider";
import { useLandingSectionInView } from "@/hooks/use-landing-section-in-view";
import {
  TOOL_CARDS_DEMO_DELTA_SEQUENCE,
  TOOL_CARDS_DEMO_DELTA_TICK_MS,
  TOOL_CARDS_DEMO_FINAL_HOLD_MS,
  TOOL_CARDS_DEMO_STREAM_CHAR_MS,
  TOOL_CARDS_DEMO_TOOL_GAP_MS,
  buildToolCardsDemoItems,
  createCompletedToolCardsSnapshot,
  createInitialToolCardsSnapshot,
  type ToolCardsDemoSnapshot,
} from "@/lib/landing-tool-cards-demo-script";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

type LandingToolCardsDemoProps = {
  className?: string;
};

export function LandingToolCardsDemo({ className }: LandingToolCardsDemoProps) {
  const { messages } = useI18n();
  const copy = messages.landing.trio.toolCards;
  const { ref, inView } = useLandingSectionInView(0.15);
  const prefersReducedMotion = usePrefersReducedMotion();
  const [snapshot, setSnapshot] = useState<ToolCardsDemoSnapshot>(createInitialToolCardsSnapshot);
  const [enteringItemId, setEnteringItemId] = useState<string | null>(null);
  const [previousInView, setPreviousInView] = useState(inView);
  if (previousInView !== inView) {
    setPreviousInView(inView);
    if (!inView) {
      setSnapshot(createInitialToolCardsSnapshot());
      setEnteringItemId(null);
    }
  }

  const effectiveSnapshot = useMemo(
    () => (prefersReducedMotion ? createCompletedToolCardsSnapshot(copy) : snapshot),
    [copy, prefersReducedMotion, snapshot],
  );
  const effectiveEnteringItemId = prefersReducedMotion ? null : enteringItemId;

  const items = useMemo(
    () => buildToolCardsDemoItems(effectiveSnapshot, copy),
    [effectiveSnapshot, copy],
  );

  useEffect(() => {
    if (!inView || prefersReducedMotion) {
      return;
    }

    let timers: number[] = [];
    let streamInterval: number | null = null;
    const animatedIds = new Set<string>();

    const clearTimers = () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers = [];
      if (streamInterval !== null) {
        window.clearInterval(streamInterval);
        streamInterval = null;
      }
    };

    const schedule = (fn: () => void, delayMs: number) => {
      const id = window.setTimeout(fn, delayMs);
      timers.push(id);
    };

    const markEntering = (id: string) => {
      if (animatedIds.has(id)) {
        return;
      }
      animatedIds.add(id);
      setEnteringItemId(id);
      schedule(() => {
        setEnteringItemId((current) => (current === id ? null : current));
      }, 320);
    };

    const runLoop = () => {
      clearTimers();
      setSnapshot({ ...createInitialToolCardsSnapshot(), showUser: true });
      setEnteringItemId(null);
      animatedIds.clear();

      let delay = TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({ ...prev, searchPhase: "running" }));
        markEntering("search");
      }, delay);
      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({ ...prev, searchPhase: "succeeded" }));
      }, delay);
      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({ ...prev, readPhase: "running" }));
        markEntering("read");
      }, delay);
      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({ ...prev, readPhase: "succeeded" }));
      }, delay);
      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({
          ...prev,
          editPhase: "running",
          editDelta: { added: 1, removed: 1 },
        }));
        markEntering("edit");
      }, delay);

      TOOL_CARDS_DEMO_DELTA_SEQUENCE.slice(1).forEach((value) => {
        delay += TOOL_CARDS_DEMO_DELTA_TICK_MS;
        schedule(() => {
          setSnapshot((prev) => ({
            ...prev,
            editDelta: { added: value, removed: value },
          }));
        }, delay);
      });

      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({ ...prev, editPhase: "succeeded" }));
      }, delay);
      delay += TOOL_CARDS_DEMO_TOOL_GAP_MS;

      schedule(() => {
        setSnapshot((prev) => ({
          ...prev,
          showAssistant: true,
          assistantText: "",
          assistantPending: true,
        }));
        markEntering("assistant");

        let charIndex = 0;
        const fullText = copy.assistantMessage;

        if (streamInterval !== null) {
          window.clearInterval(streamInterval);
          streamInterval = null;
        }
        const intervalId = window.setInterval(() => {
          charIndex += 1;
          const nextText = fullText.slice(0, charIndex);
          const done = charIndex >= fullText.length;

          setSnapshot((prev) => ({
            ...prev,
            assistantText: nextText,
            assistantPending: !done,
          }));

          if (done) {
            window.clearInterval(intervalId);
            if (streamInterval === intervalId) {
              streamInterval = null;
            }
          }
        }, TOOL_CARDS_DEMO_STREAM_CHAR_MS);
        streamInterval = intervalId;
      }, delay);

      const streamDuration = copy.assistantMessage.length * TOOL_CARDS_DEMO_STREAM_CHAR_MS;
      delay += streamDuration + TOOL_CARDS_DEMO_FINAL_HOLD_MS;

      schedule(runLoop, delay);
    };

    runLoop();

    return clearTimers;
  }, [inView, copy.assistantMessage, prefersReducedMotion]);

  return (
    <div
      ref={ref}
      aria-hidden
      className={cn("pointer-events-none h-full min-h-0 select-none", className)}
    >
      <LandingToolCardsConversation items={items} enteringItemId={effectiveEnteringItemId} />
    </div>
  );
}
