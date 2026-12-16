"use client";

import { useEffect, useState } from "react";

import { useLandingSectionInView } from "@/hooks/use-landing-section-in-view";
import { useI18n } from "@/i18n/provider";
import { useTranslation } from "@/lib/desktop-preview-i18n";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { usePrefersReducedMotion } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

const TIMELINE_MS = {
  thinking: 200,
  reviewing: 750,
  gptDone: 1650,
  geminiDone: 2050,
  triaging: 2350,
  triaged: 3150,
  fixing: 3500,
  verdict: 4650,
  resolved: 5400,
};
const CYCLE_MS = 10_800;

const MODEL_REVIEWERS = [
  { id: "gpt", modelName: "GPT-6.3 Astra", doneAt: TIMELINE_MS.gptDone },
  { id: "claude", modelName: "Claude Fable 5.2", doneAt: TIMELINE_MS.triaging },
  { id: "gemini", modelName: "Gemini 4 Neon", doneAt: TIMELINE_MS.geminiDone },
] as const;

const STAGE_ROW_TRANSITION_CLASS =
  "aria-hidden:pointer-events-none aria-hidden:translate-y-1.5 aria-hidden:opacity-0 transition-[opacity,translate,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

const SEVERITY_BADGE_CLASS: Record<"P0" | "P1", string> = {
  P0: "border-foreground/20 bg-foreground/8 text-foreground dark:border-white/18 dark:bg-white/10",
  P1: "border-border/80 bg-muted/60 text-muted-foreground dark:border-white/12 dark:bg-white/[0.05]",
};

function SubagentRow({
  role,
  modelName,
  visible,
  running,
}: {
  role: string;
  modelName: string;
  visible: boolean;
  running: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      aria-hidden={!visible}
      className={cn(
        "flex min-w-0 items-center justify-between gap-3 py-0.5 text-[13px] leading-relaxed",
        STAGE_ROW_TRANSITION_CLASS,
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        <span
          className={cn(
            FONT_WEIGHT_NORMAL,
            running ? "spirit-thinking-shimmer-text tracking-wide" : "text-muted-foreground",
          )}
        >
          {t("tool.subagent", { defaultValue: "Subagent" })}
        </span>{" "}
        <span className="text-foreground-subtle">{role}</span>
      </span>
      <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs">
        <span dir="ltr" className={`${FONT_WEIGHT_NORMAL} text-muted-foreground`}>
          {modelName}
        </span>
        <span className="text-foreground-subtle">
          {t("app.modelPickerEffortValues.high", { defaultValue: "High" })}
        </span>
      </span>
    </div>
  );
}

export function LandingMultiModelReviewDemo() {
  const { messages } = useI18n();
  const { ref, inView } = useLandingSectionInView();
  const prefersReducedMotion = usePrefersReducedMotion();
  const copy = messages.landing.agent.reviewDemo;
  const [elapsed, setElapsed] = useState(0);
  const time = prefersReducedMotion ? TIMELINE_MS.resolved : elapsed;
  const thinking = time >= TIMELINE_MS.thinking && time < TIMELINE_MS.reviewing;
  const triaging = time >= TIMELINE_MS.triaging && time < TIMELINE_MS.triaged;

  useEffect(() => {
    if (prefersReducedMotion || !inView) return;

    let timer: number;
    const steps = Object.values(TIMELINE_MS);
    function advance(time: number) {
      setElapsed(time);
      const next = steps.find((step) => step > time);
      timer = window.setTimeout(() => advance(next ?? 0), (next ?? CYCLE_MS) - time);
    }

    advance(0);
    return () => window.clearTimeout(timer);
  }, [inView, prefersReducedMotion]);

  return (
    <div
      ref={ref}
      data-spirit-preview-shell="darwin"
      className="relative flex w-full flex-1 flex-col rounded-[10px] border border-border/80 bg-background px-5 py-5 shadow-[0_20px_56px_-18px_rgba(0,0,0,0.14)] dark:border-white/10 dark:bg-[#000000] dark:shadow-[0_28px_72px_rgba(0,0,0,0.52)] sm:px-7 sm:py-6"
    >
      <div className="@container flex flex-col gap-3 sm:gap-4">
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

        <div aria-hidden={time < TIMELINE_MS.thinking} className={STAGE_ROW_TRANSITION_CLASS}>
          <span
            className={cn(
              `text-[13px] ${FONT_WEIGHT_NORMAL} tracking-wide`,
              thinking ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
            )}
          >
            {thinking
              ? messages.desktop.conversation.thinking
              : messages.desktop.conversation.thought}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          {MODEL_REVIEWERS.map(({ id, modelName, doneAt }) => (
            <SubagentRow
              key={id}
              role={copy.reviewers[id].role}
              modelName={modelName}
              visible={time >= TIMELINE_MS.reviewing}
              running={time >= TIMELINE_MS.reviewing && time < doneAt}
            />
          ))}
        </div>

        <div
          aria-hidden={time < TIMELINE_MS.triaging}
          className={cn("grid text-[13px] leading-relaxed", STAGE_ROW_TRANSITION_CLASS)}
        >
          {triaging && (
            <span className="col-start-1 row-start-1 spirit-thinking-shimmer-text tracking-wide">
              {copy.triaging}
            </span>
          )}
          <span
            className={cn(
              "col-start-1 row-start-1 flex flex-wrap items-baseline gap-x-1.5",
              triaging && "invisible",
            )}
          >
            <span className="text-muted-foreground">{copy.triageHeadline}</span>
            <span className="text-foreground-subtle">{copy.triageDetail}</span>
          </span>
        </div>

        <SubagentRow
          role={copy.fixRole}
          modelName="Claude Opus 5.5"
          visible={time >= TIMELINE_MS.fixing}
          running={time >= TIMELINE_MS.fixing && time < TIMELINE_MS.verdict}
        />

        <div
          aria-hidden={time < TIMELINE_MS.verdict}
          className={cn("space-y-2 sm:space-y-3", STAGE_ROW_TRANSITION_CLASS)}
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
                <span className="min-w-0 flex-1">{item.summary}</span>
                <span
                  dir="ltr"
                  className="hidden shrink-0 text-xs text-foreground-subtle sm:inline"
                >
                  {item.scope}
                </span>
              </li>
            ))}
          </ul>
          <p
            aria-hidden={time < TIMELINE_MS.resolved}
            className={cn(
              "text-[13px] leading-relaxed text-foreground",
              STAGE_ROW_TRANSITION_CLASS,
            )}
          >
            {copy.resolution}
          </p>
        </div>
      </div>
    </div>
  );
}
