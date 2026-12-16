import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { useState } from "react";

import { useTranslation } from "react-i18next";

import { AgentMarkdownMessage } from "@/components/agent-markdown-message";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import { TOOL_CARD_EXPAND_CHEVRON_CLASS } from "@/components/tool-call/tool-call-chrome";
import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
  ReadManagedImagePreview,
  ReadManagedVideoPreview,
} from "@/components/tool-call/tool-call-types";
import { assistantCompactionLive } from "@/lib/conversation-compaction-ui";
import {
  isGenericPendingCompactionStatusText,
  isGenericPendingThinkingStatusText,
} from "@/lib/subagent-display";
import { cn } from "@spiritagent/ui/cn";
import type { ConversationMessageSnapshot, PendingAssistantAux } from "@spiritagent/api/types";

/** Toggles `.spirit-thinking-shimmer-text` with `active` (styles and animation in `styles.css`). */
export function ReasoningLabelWithShimmer({
  active,
  activeLabel,
  idleLabel,
}: {
  active: boolean;
  activeLabel: string;
  idleLabel: string;
}) {
  return (
    <span
      className={cn(
        "shrink-0 text-[13px] font-normal tracking-wide",
        active ? "spirit-thinking-shimmer-text" : "text-muted-foreground",
      )}
    >
      {active ? activeLabel : idleLabel}
    </span>
  );
}

export function ThinkingLabelWithShimmer({ active }: { active: boolean }) {
  const { t } = useTranslation();
  return (
    <ReasoningLabelWithShimmer
      active={active}
      activeLabel={t("app.reasoningThinkingActive")}
      idleLabel={t("app.reasoningThinkingIdle")}
    />
  );
}

export function CompactionLabelWithShimmer({ active }: { active: boolean }) {
  const { t } = useTranslation();
  return (
    <ReasoningLabelWithShimmer
      active={active}
      activeLabel={t("app.reasoningCompactingActive")}
      idleLabel={t("app.reasoningCompactingIdle")}
    />
  );
}

function useAutoExpandedCollapsibleState(
  autoExpanded: boolean,
): [boolean, (open: boolean) => void] {
  const [manualOpen, setManualOpen] = useState(false);
  const [prevAutoExpanded, setPrevAutoExpanded] = useState(autoExpanded);

  if (prevAutoExpanded !== autoExpanded) {
    setPrevAutoExpanded(autoExpanded);
    if (prevAutoExpanded && !autoExpanded && manualOpen) {
      setManualOpen(false);
    }
  }

  return [manualOpen, setManualOpen];
}

export function AssistantThinkingCollapsible({
  message,
  reasoningLive,
  collapseDuringToolPreview,
  readManagedImagePreviewDataUrl,
  readManagedVideoPreviewUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
}: {
  message: ConversationMessageSnapshot;
  /** Computed by the parent from messages/listIndex (isAssistantReasoningLive). */
  reasoningLive: boolean;
  collapseDuringToolPreview: boolean;
  readManagedImagePreviewDataUrl: ReadManagedImagePreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
}) {
  const thinking = message.aux?.thinking?.trim() ?? "";
  const showThinkingBody = Boolean(thinking && !isGenericPendingThinkingStatusText(thinking));
  const thinkingActive = reasoningLive && !collapseDuringToolPreview;
  const autoExpanded = thinkingActive && showThinkingBody;
  const [manualOpen, setManualOpen] = useAutoExpandedCollapsibleState(autoExpanded);

  const expanded = showThinkingBody && (autoExpanded || manualOpen);
  const interactive = showThinkingBody && !autoExpanded;

  if (!thinking && !reasoningLive) {
    return null;
  }
  if (!showThinkingBody && !thinkingActive) {
    return null;
  }

  return (
    <AnimatedCollapse
      open={expanded}
      onOpenChange={(open) => {
        if (!interactive) {
          return;
        }
        setManualOpen(open);
      }}
      className="min-w-0 py-0.5"
    >
      {interactive ? (
        <AnimatedCollapseTrigger className="group flex w-full min-w-0 cursor-pointer items-center gap-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          <ThinkingLabelWithShimmer active={thinkingActive} />
          <ChevronRight
            className={cn(
              TOOL_CARD_EXPAND_CHEVRON_CLASS,
              "motion-reduce:transition-none",
              expanded ? "rotate-90" : "rtl:rotate-180",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        </AnimatedCollapseTrigger>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-1">
          <ThinkingLabelWithShimmer active={thinkingActive} />
        </div>
      )}
      {showThinkingBody ? (
        <AnimatedCollapseContent className="min-w-0">
          <div className="overflow-hidden pt-1.5 [&_p:last-child]:mb-0 [&_ul:last-child]:mb-0 [&_ol:last-child]:mb-0 [&_blockquote:last-child]:mb-0 [&_pre:last-child]:mb-0">
            <AgentMarkdownMessage
              content={thinking}
              streaming={thinkingActive && expanded}
              tone="muted"
              readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
              readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
              readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
              readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
              localImageBaseDir={localImageBaseDir}
              localImageAllowedRootDir={localImageAllowedRootDir}
            />
          </div>
        </AnimatedCollapseContent>
      ) : null}
    </AnimatedCollapse>
  );
}

export function AssistantCompactionCollapsible({
  message,
  pendingAuxState,
  readManagedImagePreviewDataUrl,
  readManagedVideoPreviewUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  localImageBaseDir,
  localImageAllowedRootDir,
}: {
  message: ConversationMessageSnapshot;
  pendingAuxState?: PendingAssistantAux;
  readManagedImagePreviewDataUrl: ReadManagedImagePreview;
  readManagedVideoPreviewUrl: ReadManagedVideoPreview;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  localImageBaseDir?: string;
  localImageAllowedRootDir?: string;
}) {
  const compaction = message.aux?.compaction?.trim() ?? "";
  const compactionLive = assistantCompactionLive(message, pendingAuxState);
  const showCompactionBody = Boolean(
    compaction && !isGenericPendingCompactionStatusText(compaction),
  );
  const compactionActive = compactionLive;
  const autoExpanded = compactionActive && showCompactionBody;
  const [manualOpen, setManualOpen] = useAutoExpandedCollapsibleState(autoExpanded);

  const expanded = showCompactionBody && (autoExpanded || manualOpen);
  const interactive = showCompactionBody && !autoExpanded;

  return (
    <AnimatedCollapse
      open={expanded}
      onOpenChange={(open) => {
        if (!interactive) {
          return;
        }
        setManualOpen(open);
      }}
      className="min-w-0 py-0.5"
    >
      {interactive ? (
        <AnimatedCollapseTrigger className="group flex w-full min-w-0 cursor-pointer items-center gap-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          <CompactionLabelWithShimmer active={compactionActive} />
          <ChevronRight
            className={cn(
              TOOL_CARD_EXPAND_CHEVRON_CLASS,
              "motion-reduce:transition-none",
              expanded ? "rotate-90" : "rtl:rotate-180",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        </AnimatedCollapseTrigger>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-1">
          <CompactionLabelWithShimmer active={compactionActive} />
        </div>
      )}
      {showCompactionBody ? (
        <AnimatedCollapseContent className="min-w-0">
          <div className="overflow-hidden pt-1.5 [&_p:last-child]:mb-0 [&_ul:last-child]:mb-0 [&_ol:last-child]:mb-0 [&_blockquote:last-child]:mb-0 [&_pre:last-child]:mb-0">
            <AgentMarkdownMessage
              content={compaction}
              streaming={compactionActive}
              tone="muted"
              readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
              readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
              readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
              readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
              localImageBaseDir={localImageBaseDir}
              localImageAllowedRootDir={localImageAllowedRootDir}
            />
          </div>
        </AnimatedCollapseContent>
      ) : null}
    </AnimatedCollapse>
  );
}
