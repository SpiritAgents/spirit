"use client";

import { useEffect, useState } from "react";

import { useLandingSectionInView } from "@/hooks/use-landing-section-in-view";
import { useI18n } from "@/i18n/provider";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

type ReviewSubagentId = "gpt" | "claude" | "gemini";
type SubagentPhase = "hidden" | "running" | "done";
type TriagePhase = "hidden" | "running" | "done";

type DemoStage = {
  thoughtVisible: boolean;
  thoughtLive: boolean;
  subagents: Record<ReviewSubagentId, SubagentPhase>;
  triage: TriagePhase;
  verdictVisible: boolean;
};

const INITIAL_STAGE: DemoStage = {
  thoughtVisible: false,
  thoughtLive: false,
  subagents: { gpt: "hidden", claude: "hidden", gemini: "hidden" },
  triage: "hidden",
  verdictVisible: false,
};

const SETTLED_STAGE: DemoStage = {
  thoughtVisible: true,
  thoughtLive: false,
  subagents: { gpt: "done", claude: "done", gemini: "done" },
  triage: "done",
  verdictVisible: true,
};

type ModelReviewerMeta = {
  id: ReviewSubagentId;
  modelName: string;
};

const MODEL_REVIEWERS: readonly ModelReviewerMeta[] = [
  {
    id: "gpt",
    modelName: "GPT-6.3 Astra",
  },
  {
    id: "claude",
    modelName: "Claude Fable 5.2",
  },
  {
    id: "gemini",
    modelName: "Gemini 4 Neon",
  },
];

const STAGE_ROW_TRANSITION_CLASS =
  "transition-[opacity,translate,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

const SEVERITY_BADGE_CLASS: Record<"P0" | "P1", string> = {
  P0: "border-foreground/20 bg-foreground/8 text-foreground dark:border-white/18 dark:bg-white/10",
  P1: "border-border/80 bg-muted/60 text-muted-foreground dark:border-white/12 dark:bg-white/[0.05]",
};

export function LandingMultiModelReviewDemo() {
  const { messages } = useI18n();
  const { t } = useTranslation();
  const { ref, inView } = useLandingSectionInView();
  const prefersReducedMotion = usePrefersReducedMotion();
  const copy = messages.landing.agent.reviewDemo;
  const subagentLabel = t("tool.subagent", { defaultValue: "Subagent" });
  const effortHighLabel = t("app.modelPickerEffortValues.high", { defaultValue: "High" });

  const [stage, setStage] = useState<DemoStage>(INITIAL_STAGE);
  const displayedStage = prefersReducedMotion ? SETTLED_STAGE : stage;

  useEffect(() => {
    if (prefersReducedMotion || !inView) {
      return;
    }

    let cancelled = false;
    const timers: number[] = [];

    const schedule = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        if (!cancelled) {
          fn();
        }
      }, ms);
      timers.push(id);
    };

    const runCycle = () => {
      setStage(INITIAL_STAGE);

      schedule(() => {
        setStage({
          thoughtVisible: true,
          thoughtLive: true,
          subagents: { gpt: "hidden", claude: "hidden", gemini: "hidden" },
          triage: "hidden",
          verdictVisible: false,
        });
      }, 350);

      schedule(() => {
        setStage({
          thoughtVisible: true,
          thoughtLive: false,
          subagents: { gpt: "running", claude: "running", gemini: "running" },
          triage: "hidden",
          verdictVisible: false,
        });
      }, 1050);

      schedule(() => {
        setStage((current) => ({
          ...current,
          subagents: { ...current.subagents, gpt: "done" },
        }));
      }, 2400);

      schedule(() => {
        setStage((current) => ({
          ...current,
          subagents: { ...current.subagents, gemini: "done" },
        }));
      }, 3050);

      schedule(() => {
        setStage((current) => ({
          ...current,
          subagents: { ...current.subagents, claude: "done" },
          triage: "running",
        }));
      }, 3650);

      schedule(() => {
        setStage(SETTLED_STAGE);
      }, 4550);

      schedule(() => {
        runCycle();
      }, 11_800);
    };

    runCycle();

    return () => {
      cancelled = true;
      for (const id of timers) {
        window.clearTimeout(id);
      }
    };
  }, [inView, prefersReducedMotion]);

  return (
    <div
      ref={ref}
      data-spirit-preview-shell="darwin"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[10px] border border-border/80 bg-background px-5 py-5 shadow-[0_20px_56px_-18px_rgba(0,0,0,0.14)] dark:border-white/10 dark:bg-[#000000] dark:shadow-[0_28px_72px_rgba(0,0,0,0.52)] sm:px-7 sm:py-6"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden">
        {/* User prompt bubble with Spirit's native /review skill chip styling */}
        <div className="flex justify-end">
          <div className="max-w-[92%] rounded-2xl rounded-ee-md bg-muted px-3.5 py-2 text-[13px] leading-relaxed text-foreground dark:bg-muted/65">
            <span
              dir="ltr"
              className={`me-1.5 inline whitespace-nowrap ${FONT_WEIGHT_NORMAL} text-yellow-600 dark:text-amber-400`}
            >
              /review
            </span>
            <span>{copy.userPrompt}</span>
          </div>
        </div>

        {/* Orchestrator thinking row */}
        <div
          className={cn(
            STAGE_ROW_TRANSITION_CLASS,
            displayedStage.thoughtVisible
              ? "translate-y-0 opacity-100"
              : "pointer-events-none translate-y-1.5 opacity-0",
          )}
        >
          <span
            className={cn(
              `text-[13px] ${FONT_WEIGHT_NORMAL} tracking-wide`,
              displayedStage.thoughtLive ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
            )}
          >
            {displayedStage.thoughtLive
              ? messages.desktop.conversation.thinking
              : messages.desktop.conversation.thought}
          </span>
        </div>

        {/* Minimal Desktop-aligned concurrent multi-model subagent lines */}
        <div className="flex flex-col gap-2">
          {MODEL_REVIEWERS.map(({ id, modelName }) => {
            const phase = displayedStage.subagents[id];
            const visible = phase !== "hidden";
            const running = phase === "running";
            const reviewerCopy = copy.reviewers[id];

            return (
              <div
                key={id}
                className={cn(
                  "flex min-w-0 items-center justify-between gap-3 py-0.5 text-[13px] leading-relaxed",
                  STAGE_ROW_TRANSITION_CLASS,
                  visible
                    ? "translate-y-0 opacity-100"
                    : "pointer-events-none translate-y-1.5 opacity-0",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  <span
                    className={cn(
                      FONT_WEIGHT_NORMAL,
                      running
                        ? "spirit-thinking-shimmer-text tracking-wide"
                        : "text-muted-foreground",
                    )}
                  >
                    {subagentLabel}
                  </span>{" "}
                  <span className="text-foreground-subtle">{reviewerCopy.role}</span>
                </span>

                <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs">
                  <span dir="ltr" className={`${FONT_WEIGHT_NORMAL} text-muted-foreground`}>
                    {modelName}
                  </span>
                  <span className="text-foreground-subtle">{effortHighLabel}</span>
                </span>
              </div>
            );
          })}
        </div>

        {/* Independent skeptical triage status line */}
        <div
          className={cn(
            "text-[13px] leading-relaxed",
            STAGE_ROW_TRANSITION_CLASS,
            displayedStage.triage !== "hidden"
              ? "translate-y-0 opacity-100"
              : "pointer-events-none translate-y-1.5 opacity-0",
          )}
        >
          {displayedStage.triage === "running" ? (
            <span className="spirit-thinking-shimmer-text tracking-wide">{copy.triaging}</span>
          ) : (
            <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
              <span className="text-muted-foreground">{copy.triageHeadline}</span>
              <span className="text-foreground-subtle">{copy.triageDetail}</span>
            </span>
          )}
        </div>

        {/* Synthesized adversarial verdict */}
        <div
          className={cn(
            "space-y-2",
            STAGE_ROW_TRANSITION_CLASS,
            displayedStage.verdictVisible
              ? "translate-y-0 opacity-100"
              : "pointer-events-none translate-y-1.5 opacity-0",
          )}
        >
          <p className="text-[13px] leading-relaxed text-foreground">{copy.verdictIntro}</p>
          <ul className="space-y-1.5">
            {copy.verdictItems.map((item) => (
              <li
                key={item.scope}
                className="flex items-baseline gap-2 text-xs leading-relaxed text-foreground/85"
              >
                <span
                  dir="ltr"
                  className={cn(
                    `inline-flex shrink-0 items-center rounded border px-1.5 py-0.25 text-[10px] leading-tight ${FONT_WEIGHT_MEDIUM}`,
                    SEVERITY_BADGE_CLASS[item.severity],
                  )}
                >
                  {item.severity}
                </span>
                <span className="min-w-0 flex-1 truncate">{item.summary}</span>
                <span
                  dir="ltr"
                  className="hidden shrink-0 text-xs text-foreground-subtle sm:inline"
                >
                  {item.scope}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
