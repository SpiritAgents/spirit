import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { joinWithCjkSpacing } from "@spiritagent/ui/cjk";
import { parseToolArgsExcerpt } from "@/lib/tool-args-excerpt";

export type AskQuestionsAnswerGroup = {
  question: string;
  /** Readable answers in card order: option labels resolved from ids, then any custom text. */
  answers: string[];
};

type AskQuestionsRequestRecord = {
  questions?: Array<{
    id?: string;
    title?: string;
    options?: Array<{ id?: string; label?: string }>;
  }>;
};

type AskQuestionsResultRecord = {
  status?: string;
  answers?: Array<{
    questionId?: string;
    selectedOptionIds?: string[];
    customText?: string;
  }>;
};

export function resolveAskQuestionsAnswerGroups(
  tool: Pick<ToolBlockSnapshot, "argsExcerpt" | "outputExcerpt">,
): AskQuestionsAnswerGroup[] | undefined {
  const request = parseToolArgsExcerpt(tool.argsExcerpt) as AskQuestionsRequestRecord | undefined;
  const result = parseToolArgsExcerpt(tool.outputExcerpt) as AskQuestionsResultRecord | undefined;
  const questions = Array.isArray(request?.questions) ? request.questions : [];

  // A skipped form still shows its questions, each with the no-selection placeholder.
  if (result?.status === "skipped") {
    const skippedGroups = questions
      .filter((question) => typeof question?.title === "string" && question.title.trim())
      .map((question) => ({ question: (question?.title ?? "").trim(), answers: [] }));
    return skippedGroups.length > 0 ? skippedGroups : undefined;
  }

  const answers = result?.answers;
  if (!Array.isArray(answers) || answers.length === 0) {
    return undefined;
  }

  const groups: AskQuestionsAnswerGroup[] = [];
  for (const answer of answers) {
    if (!answer || typeof answer !== "object") {
      continue;
    }
    const question = questions.find((entry) => entry?.id === answer.questionId);
    const optionLabelById = new Map(
      (question?.options ?? [])
        .filter((option) => typeof option?.id === "string")
        .map((option) => [option.id as string, option.label ?? (option.id as string)]),
    );
    const selected = (Array.isArray(answer.selectedOptionIds) ? answer.selectedOptionIds : [])
      .filter((id): id is string => typeof id === "string")
      .map((id) => optionLabelById.get(id) ?? id);
    const customText = typeof answer.customText === "string" ? answer.customText.trim() : "";
    const resolved = customText ? [...selected, customText] : selected;
    groups.push({
      question: question?.title?.trim() || (answer.questionId ?? ""),
      answers: resolved,
    });
  }
  return groups.length > 0 ? groups : undefined;
}

/** Joins multi-select answers with the locale's official list conjunction (CLDR via Intl). */
export function joinAnswersForLocale(answers: readonly string[], locale: string): string {
  return joinWithCjkSpacing(
    ...new Intl.ListFormat(locale, { type: "conjunction", style: "long" })
      .formatToParts(answers)
      .map((part) => part.value),
  );
}
