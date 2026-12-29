import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { X } from "@spiritagent/icons/x";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@spiritagent/ui/card";
import { Input } from "@spiritagent/ui/input";
import type { QuestionDraft } from "@/hooks/useDesktopRuntime";
import {
  DESKTOP_CHROME_TOGGLE_ICON_BTN,
  DESKTOP_INSET_SURFACE,
  instantHoverMotionClass,
} from "@/lib/desktop-chrome";
import { isMacDesktopPlatform } from "@/lib/desktop-shell";
import {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
  desktopComposerSurfaceBackdropClass,
  desktopFloatingComposerSurfaceBackdropClass,
} from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { PendingQuestionsSnapshot } from "@spiritagent/api/types";

const questionRowBleedClass = "-mx-2 box-border w-[calc(100%+1rem)] px-2";

const questionOverlayHoverClass =
  "hover:bg-overlay-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 aria-expanded:bg-overlay-hover aria-expanded:hover:bg-overlay-hover";

const questionOptionSurfaceClass = cn(
  DESKTOP_INSET_SURFACE,
  "[--spirit-inset-surface-y:2px]",
  "rounded-lg border-0 bg-transparent py-2",
  "hover:before:bg-overlay-hover focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50 aria-expanded:before:bg-overlay-hover aria-expanded:hover:before:bg-overlay-hover",
);

const questionRowIndexClass = "text-muted-foreground [font-variant-numeric:lining-nums]";

const questionRowLayoutClass = "grid grid-cols-[1.125rem_minmax(0,1fr)] items-start gap-x-1";

const questionRowTextClass = "text-card-foreground";

const questionOptionClass = cn(
  questionRowLayoutClass,
  "text-start outline-none transition-none leading-snug",
  questionRowBleedClass,
  questionOptionSurfaceClass,
  instantHoverMotionClass,
);

const questionInputRowClass = cn(
  "grid grid-cols-[1.125rem_minmax(0,1fr)_auto] items-center gap-x-1",
  questionRowBleedClass,
);

const questionInputInnerClass = cn(
  "h-7 min-h-7 min-w-0 flex-1 border-0 bg-transparent px-0 py-0 text-sm shadow-none dark:!bg-transparent",
  questionRowTextClass,
  "placeholder:text-foreground-subtle focus-visible:border-transparent focus-visible:ring-0",
  "hover:bg-transparent focus-visible:bg-transparent",
);

type PendingQuestionsCardProps = {
  pendingQuestions: PendingQuestionsSnapshot;
  questionDrafts: Record<string, QuestionDraft>;
  questionsBusy: boolean;
  useTranslucency?: boolean;
  surfaceAppearance?: "default" | "floating-frosted";
  onUpdateDraft(questionId: string, updater: (draft: QuestionDraft) => QuestionDraft): void;
  onSubmitQuestions(): void;
  onSkipQuestions(): void;
};

const MAX_REMEMBERED_QUESTION_STEPS = 32;
const rememberedQuestionIndexByToolCallId = new Map<string, number>();

function readRememberedQuestionIndex(toolCallId: string, questionCount: number): number {
  const stored = rememberedQuestionIndexByToolCallId.get(toolCallId) ?? 0;
  return Math.max(0, Math.min(stored, Math.max(questionCount - 1, 0)));
}

function writeRememberedQuestionIndex(toolCallId: string, index: number): void {
  rememberedQuestionIndexByToolCallId.set(toolCallId, index);
  if (rememberedQuestionIndexByToolCallId.size > MAX_REMEMBERED_QUESTION_STEPS) {
    const oldestKey = rememberedQuestionIndexByToolCallId.keys().next().value;
    if (oldestKey !== undefined) {
      rememberedQuestionIndexByToolCallId.delete(oldestKey);
    }
  }
}

function emptyQuestionDraft(): QuestionDraft {
  return {
    selectedOptionIds: [],
    customText: "",
  };
}

export function PendingQuestionsCard({
  pendingQuestions,
  questionDrafts,
  questionsBusy,
  useTranslucency = false,
  surfaceAppearance = "default",
  onUpdateDraft,
  onSubmitQuestions,
  onSkipQuestions,
}: PendingQuestionsCardProps) {
  const { t } = useTranslation();
  const questions = pendingQuestions.request.questions;
  const [currentIndex, setCurrentIndex] = useState(() =>
    readRememberedQuestionIndex(pendingQuestions.toolCallId, questions.length),
  );
  const [currentToolCallId, setCurrentToolCallId] = useState(pendingQuestions.toolCallId);
  if (currentToolCallId !== pendingQuestions.toolCallId) {
    setCurrentToolCallId(pendingQuestions.toolCallId);
    setCurrentIndex(readRememberedQuestionIndex(pendingQuestions.toolCallId, questions.length));
  }

  const updateCurrentIndex = (updater: (index: number) => number) => {
    setCurrentIndex((prev) => {
      const next = Math.max(0, Math.min(updater(prev), Math.max(questions.length - 1, 0)));
      writeRememberedQuestionIndex(pendingQuestions.toolCallId, next);
      return next;
    });
  };

  const question = questions[currentIndex];
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = cardRef.current;
    if (!card || !question || questionsBusy || !question.options.length) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        (event.key !== "ArrowUp" && event.key !== "ArrowDown")
      )
        return;
      const target = event.target instanceof HTMLElement ? event.target : document.activeElement;
      if (card.closest('[inert], [hidden], [aria-hidden="true"]')) return;
      const shell = card.closest('[data-spirit-surface="conversation-shell"]');
      if (target === document.body) {
        if (
          document.querySelectorAll('[data-spirit-surface="pending-questions-card"]').length !==
            1 ||
          document.querySelector('[aria-modal="true"], [role="menu"]')
        )
          return;
      } else if (target !== shell && !card.contains(target)) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const options = Array.from(card.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
      const index = options.findIndex((option) => option === target);
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next =
        index < 0
          ? direction > 0
            ? 0
            : options.length - 1
          : (index + direction + options.length) % options.length;
      const option = question.options[next];
      if (!option || !options[next]) return;
      event.preventDefault();
      options[next].focus();
      if (!question.allowMultiple) {
        onUpdateDraft(question.id, (current) => ({ ...current, selectedOptionIds: [option.id] }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [question, questionsBusy, onUpdateDraft]);
  if (!question) {
    return null;
  }

  const draft = questionDrafts[question.id] ?? emptyQuestionDraft();
  const allowCustomText = question.allowCustomText !== false || !question.options.length;
  const isLastQuestion = currentIndex >= questions.length - 1;

  const handleContinue = () => {
    if (!isLastQuestion) {
      updateCurrentIndex((index) => index + 1);
      return;
    }
    onSubmitQuestions();
  };

  const handleSingleSelect = (optionId: string) => {
    onUpdateDraft(question.id, (current) => ({
      ...current,
      selectedOptionIds: [optionId],
    }));

    if (!isLastQuestion) {
      updateCurrentIndex((current) => current + 1);
    }
  };

  const handleMultiSelectToggle = (optionId: string) => {
    onUpdateDraft(question.id, (current) => {
      const selected = current.selectedOptionIds.includes(optionId);
      const next = selected
        ? current.selectedOptionIds.filter((item) => item !== optionId)
        : [...current.selectedOptionIds, optionId];
      return {
        ...current,
        selectedOptionIds: Array.from(new Set(next)),
      };
    });
  };

  return (
    <Card
      ref={cardRef}
      data-spirit-surface="pending-questions-card"
      className={cn(
        "gap-0 py-0 text-sm ring-0",
        surfaceAppearance === "floating-frosted" && "rounded-2xl",
        DESKTOP_COMPOSER_EDGE,
        DESKTOP_ELEVATION_SHADOW_SM,
        surfaceAppearance === "floating-frosted"
          ? desktopFloatingComposerSurfaceBackdropClass(useTranslucency)
          : desktopComposerSurfaceBackdropClass(useTranslucency),
      )}
    >
      <CardHeader
        className={cn(
          "grid-cols-[minmax(0,1fr)] px-3 pt-2.5",
          question.options.length > 0 ? "pb-[2.75px]" : "pb-[4.75px]",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <CardTitle
            className="min-w-0 flex-1 line-clamp-2 break-words text-sm leading-tight"
            title={question.title}
          >
            {question.title}
          </CardTitle>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                DESKTOP_CHROME_TOGGLE_ICON_BTN,
                "text-muted-foreground",
                questionOverlayHoverClass,
              )}
              disabled={questionsBusy || currentIndex <= 0}
              onClick={() => updateCurrentIndex((index) => index - 1)}
            >
              <ChevronLeft className="rtl:scale-x-[-1]" strokeWidth={1.75} />
              <span className="sr-only">{t("app.previousQuestion")}</span>
            </Button>
            {questions.length > 1 ? (
              <span
                data-spirit-slot="question-step-counter"
                aria-live="polite"
                className="px-1 select-none text-xs tabular-nums text-muted-foreground"
              >
                {currentIndex + 1} / {questions.length}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                DESKTOP_CHROME_TOGGLE_ICON_BTN,
                "text-muted-foreground",
                questionOverlayHoverClass,
              )}
              disabled={questionsBusy || currentIndex >= questions.length - 1}
              onClick={() => updateCurrentIndex((index) => index + 1)}
            >
              <ChevronRight className="rtl:scale-x-[-1]" strokeWidth={1.75} />
              <span className="sr-only">{t("app.nextQuestion")}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                DESKTOP_CHROME_TOGGLE_ICON_BTN,
                "text-muted-foreground",
                questionOverlayHoverClass,
              )}
              disabled={questionsBusy}
              onClick={() => onSkipQuestions()}
            >
              <X strokeWidth={1.75} />
              <span className="sr-only">{t("app.skip")}</span>
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent
        className={cn("grid px-3 pb-4 pt-0", question.options.length > 0 ? "gap-0.5" : "gap-1")}
      >
        {question.options.length > 0 ? (
          <div className="grid gap-0">
            {question.options.map((option, optionIndex) => {
              const selected = question.allowMultiple
                ? draft.selectedOptionIds.includes(option.id)
                : draft.selectedOptionIds[0] === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  className={cn(questionOptionClass, selected && "before:bg-overlay-hover")}
                  disabled={questionsBusy}
                  onClick={() =>
                    question.allowMultiple
                      ? handleMultiSelectToggle(option.id)
                      : handleSingleSelect(option.id)
                  }
                >
                  <span className={questionRowIndexClass}>{optionIndex + 1}.</span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="font-normal text-card-foreground">{option.label}</span>
                    {option.summary ? (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {option.summary}
                      </p>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className={allowCustomText ? questionInputRowClass : "flex justify-end"}>
          {allowCustomText ? (
            <>
              <span className={questionRowIndexClass}>{question.options.length + 1}.</span>
              <Input
                id={`${question.id}-custom`}
                value={draft.customText}
                onChange={(event) =>
                  onUpdateDraft(question.id, (current) => ({
                    ...current,
                    customText: event.target.value,
                  }))
                }
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229 ||
                    event.altKey ||
                    event.shiftKey
                  ) {
                    return;
                  }
                  if (question.allowMultiple) {
                    const modPressed = isMacDesktopPlatform()
                      ? event.metaKey && !event.ctrlKey
                      : event.metaKey || event.ctrlKey;
                    if (!modPressed) {
                      return;
                    }
                  } else if (event.metaKey || event.ctrlKey) {
                    return;
                  }
                  event.preventDefault();
                  handleContinue();
                }}
                aria-label={t("app.customAnswerPlaceholder")}
                placeholder={t("app.customAnswerPlaceholder")}
                className={questionInputInnerClass}
                disabled={questionsBusy}
              />
            </>
          ) : null}
          <Button
            type="button"
            size="sm"
            className={cn("min-w-20", instantHoverMotionClass)}
            disabled={questionsBusy}
            onClick={handleContinue}
          >
            {questionsBusy ? (
              <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
            ) : null}
            {isLastQuestion ? t("common.done") : t("app.continue")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
