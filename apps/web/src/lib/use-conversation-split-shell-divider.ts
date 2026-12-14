import { useMemo, type RefObject } from "react";
import { useShellDivider } from "@spiritagent/ui/rendering/use-shell-divider";

import {
  CONVERSATION_SPLIT_SHELL_DIVIDER_ATTR,
  conversationSplitShellInsetBounds,
  conversationSplitShellLocalLength,
  getConversationSplitShell,
} from "@/lib/conversation-split-shell-edge";
import { useIsRtl } from "@/lib/direction";

type ConversationSplitShellLineOrientation = "horizontal" | "vertical";

type UseConversationSplitShellDividerOptions = {
  splitId: string;
  lineOrientation: ConversationSplitShellLineOrientation;
  /** Clip range: the owning split container; neither horizontal nor vertical lines are drawn outside it. */
  boundsRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
  active?: boolean;
  layoutKey?: string | number;
};

const shellDividerSyncFns = new Set<() => void>();

export function syncAllConversationSplitShellDividers(): void {
  for (const sync of shellDividerSyncFns) {
    sync();
  }
}

const SHELL_LINE_BASE_CLASS = "pointer-events-none absolute z-20 bg-border/40 transition-colors";
const SHELL_LINE_ACTIVE_CLASS = "pointer-events-none absolute z-20 bg-border/55 transition-colors";

export function useConversationSplitShellDivider(
  anchorRef: RefObject<HTMLElement | null>,
  {
    splitId,
    lineOrientation,
    boundsRef,
    enabled = true,
    active = false,
    layoutKey,
  }: UseConversationSplitShellDividerOptions,
) {
  const isRtl = useIsRtl();
  const watchRefs = useMemo(() => (boundsRef ? [boundsRef] : undefined), [boundsRef]);
  const resolvedLayoutKey = `${isRtl ? "rtl" : "ltr"}:${layoutKey ?? ""}`;

  return useShellDivider(anchorRef, {
    getShell: getConversationSplitShell,
    dividerAttr: CONVERSATION_SPLIT_SHELL_DIVIDER_ATTR,
    dividerAttrValue: splitId,
    orientation: lineOrientation,
    edge: lineOrientation === "vertical" ? (isRtl ? "right" : "left") : "top",
    enabled: enabled && Boolean(splitId.trim()),
    active,
    className: SHELL_LINE_BASE_CLASS,
    activeClassName: SHELL_LINE_ACTIVE_CLASS,
    watchRefs,
    getInsetBounds: (shell) => {
      const bounds = boundsRef?.current;
      return bounds && bounds.getClientRects().length > 0
        ? conversationSplitShellInsetBounds(shell, bounds)
        : { topPx: 0, rightPx: 0, bottomPx: 0, leftPx: 0 };
    },
    localLengthFromViewportDelta: conversationSplitShellLocalLength,
    onUnmountBehavior: "remove",
    syncRegistry: shellDividerSyncFns,
    layoutKey: resolvedLayoutKey,
  });
}
