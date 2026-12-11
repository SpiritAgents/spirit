import type { TFunction } from "i18next";

import {
  PROCESS_TOOL_CATEGORY_ORDER,
  collectProcessCategoryOrder,
  isCountableProcessTool,
  type ProcessToolCategory,
  type ProcessToolCounts,
} from "@/lib/process-tool-category";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export const PROCESS_SUMMARY_MAX_VISIBLE_CATEGORIES = 3;

const CATEGORY_I18N_KEY: Record<ProcessToolCategory, string> = {
  explore: "process.explored",
  view: "process.viewed",
  create: "process.created",
  edit: "process.edited",
  delete: "process.deleted",
  ask: "process.asked",
  diagnose: "process.diagnosed",
  generate: "process.generated",
  run: "process.ran",
  delegate: "process.delegated",
  other: "process.other",
};

export function formatProcessCategoryLabel(
  t: TFunction,
  category: ProcessToolCategory,
  count: number,
): string {
  return t(CATEGORY_I18N_KEY[category], { count });
}

export function formatProcessSummary(
  t: TFunction,
  counts: ProcessToolCounts,
  maxVisibleCategories = PROCESS_SUMMARY_MAX_VISIBLE_CATEGORIES,
  categoryOrder?: readonly ProcessToolCategory[],
): string {
  const activeCategories = categoryOrder
    ? categoryOrder.filter((category) => counts[category] > 0)
    : PROCESS_TOOL_CATEGORY_ORDER.filter((category) => counts[category] > 0);
  if (activeCategories.length === 0) {
    return "";
  }

  const visibleCategories = activeCategories.slice(0, maxVisibleCategories);
  const labels = visibleCategories.map((category) =>
    formatProcessCategoryLabel(t, category, counts[category]),
  );
  const summary = labels.join(t("process.separator"));

  if (activeCategories.length > maxVisibleCategories) {
    return `${summary}${t("process.separator")}${t("process.andMore")}`;
  }

  return summary;
}

export function countProcessAuxMessages(
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
): { thoughtCount: number } {
  let thoughtCount = 0;
  for (const index of messageIndices) {
    const message = messages[index];
    if (message?.aux?.thinking?.trim()) {
      thoughtCount += 1;
    }
  }
  return { thoughtCount };
}

function collectToolsForMessageIndices(
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
) {
  return messageIndices
    .map((index) => messages[index]?.tool)
    .filter(
      (tool): tool is NonNullable<typeof tool> =>
        tool !== undefined && isCountableProcessTool(tool),
    );
}

/** Tool counts first; otherwise summarize running/failed zero-child execute or sealed thinking rows. */
export function formatProcessGroupSummary(
  t: TFunction,
  counts: ProcessToolCounts,
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
  options?: {
    running?: boolean;
    failed?: boolean;
    hasNonElidedExecute?: boolean;
  },
): string {
  const tools = collectToolsForMessageIndices(messages, messageIndices);
  const categoryOrder = collectProcessCategoryOrder(tools);
  const toolSummary = formatProcessSummary(t, counts, undefined, categoryOrder);
  if (toolSummary) {
    return toolSummary;
  }

  if (options?.running) {
    return t("tool.execute", { context: "running" });
  }
  if (options?.failed) {
    return t("tool.execute");
  }
  if (options?.hasNonElidedExecute) {
    return t("tool.execute", { context: "succeeded" });
  }

  const { thoughtCount } = countProcessAuxMessages(messages, messageIndices);
  if (thoughtCount > 0) {
    return t("process.thought", { count: thoughtCount });
  }
  return "";
}
