import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ComposerChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import {
  extractComposerChipMetadata,
  FORK_SLASH_ALIAS,
  hasInlineAttachmentChipSegments,
  hasSkillSegment,
  isComposerPlainEmpty,
  isLiteralComposerDraft,
  segmentsToMessageText,
  segmentsToPlainText,
  type ComposerLocalFileAttachmentView,
  type RichSegment,
} from "@spiritagent/ui/composer";
import { preloadConversationList } from "@/components/conversation/conversation-view";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { shouldPromptGitBranchCheckoutBeforeSend } from "@/lib/composer-branch-checkout-gate";
import { extractChipNavigateMeta } from "@/lib/composer-chip-navigate-meta";
import type { DesktopSnapshot, SubmitUserTurnRequest } from "@spiritagent/api/types";

export interface UseComposerSendOptions {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  isEmptySession: boolean;
  isPaneIsolated: boolean;
  paneSessionId?: string;
  pendingApproval: DesktopSnapshot["conversation"]["pendingToolApproval"];
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  getLiveComposerSegments: () => RichSegment[];
  resetComposerAfterSend: () => void;
  applyForkSlash: () => void;
}

export function useComposerSend({
  runtime,
  snapshot,
  isEmptySession,
  isPaneIsolated,
  paneSessionId,
  pendingApproval,
  composerLocalFileAttachments,
  getLiveComposerSegments,
  resetComposerAfterSend,
  applyForkSlash,
}: UseComposerSendOptions) {
  const [branchCheckoutDialogOpen, setBranchCheckoutDialogOpen] = useState(false);
  const [branchCheckoutBlockedByChanges, setBranchCheckoutBlockedByChanges] = useState(false);

  const pendingComposerSendRef = useRef<{
    text: string;
    literal?: boolean;
    localFilePaths?: string[];
    referencedWorkspaceFilePaths?: string[];
    skillChipAliases?: string[];
    chipNavigateMeta?: ComposerChipNavigateMeta[];
  } | null>(null);

  const withPaneSessionId = useCallback(
    (request: SubmitUserTurnRequest & { literal?: boolean }) => ({
      ...request,
      ...(isPaneIsolated && paneSessionId ? { sessionId: paneSessionId } : {}),
    }),
    [isPaneIsolated, paneSessionId],
  );

  const checkoutBranchForComposer = useCallback(
    (branch: string, options?: { discardLocalChanges?: boolean }) => {
      if (isPaneIsolated && paneSessionId) {
        return runtime.checkoutPaneGitBranch(paneSessionId, branch, options);
      }
      return runtime.checkoutGitBranch(branch, options);
    },
    [isPaneIsolated, paneSessionId, runtime],
  );

  const composerGit = snapshot?.git;
  // The workspace snapshot can arrive before its queued Git choices are applied.
  const workspaceSwitchPending = runtime.pendingWorkspaceSwitches?.has(paneSessionId);

  const dispatchComposerSend = useCallback(
    (payload: SubmitUserTurnRequest & { literal?: boolean }) => {
      const initialSendSessionId = isEmptySession
        ? isPaneIsolated
          ? paneSessionId
          : snapshot?.activeSession?.sessionId
        : undefined;
      let releaseInitialSend: (() => void) | undefined;
      if (isEmptySession) {
        preloadConversationList();
        releaseInitialSend = runtime.beginInitialSend?.(initialSendSessionId);
      }
      void runtime.sendMessage(withPaneSessionId(payload)).then(
        (ok) => {
          // Reset the composer before releasing the empty-session hold in the same batch so the
          // bottom-docked active thread never paints stale pre-send text or attachments.
          if (ok) {
            resetComposerAfterSend();
          }
          releaseInitialSend?.();
        },
        () => {
          releaseInitialSend?.();
        },
      );
    },
    [
      isEmptySession,
      isPaneIsolated,
      paneSessionId,
      resetComposerAfterSend,
      runtime,
      snapshot?.activeSession?.sessionId,
      withPaneSessionId,
    ],
  );

  const submitComposerMessage = useCallback(() => {
    if (workspaceSwitchPending) return;
    const liveSegments = getLiveComposerSegments();
    const fullText = segmentsToMessageText(liveSegments);
    const trimmed = fullText.trim();
    const literal = isLiteralComposerDraft(liveSegments);
    if (!literal && trimmed === FORK_SLASH_ALIAS) {
      applyForkSlash();
      return;
    }
    const chipMetadata = extractComposerChipMetadata(liveSegments);
    const chipNavigateMeta = extractChipNavigateMeta(liveSegments);
    const payload = {
      text: fullText,
      ...(literal ? { literal } : {}),
      ...(composerLocalFileAttachments.length > 0
        ? {
            localFilePaths: composerLocalFileAttachments.map((item) => item.path),
          }
        : {}),
      ...(chipMetadata.referencedWorkspaceFilePaths.length > 0
        ? { referencedWorkspaceFilePaths: chipMetadata.referencedWorkspaceFilePaths }
        : {}),
      ...(chipMetadata.skillChipAliases.length > 0
        ? { skillChipAliases: chipMetadata.skillChipAliases }
        : {}),
      ...(chipNavigateMeta.length > 0 ? { chipNavigateMeta } : {}),
    };

    if (shouldPromptGitBranchCheckoutBeforeSend({ isEmptySession, git: composerGit })) {
      const selectedBranch = composerGit?.selectedBranch ?? composerGit?.branch;
      if (selectedBranch) {
        pendingComposerSendRef.current = payload;
        setBranchCheckoutDialogOpen(true);
        return;
      }
    }

    dispatchComposerSend(payload);
  }, [
    applyForkSlash,
    composerGit,
    composerLocalFileAttachments,
    dispatchComposerSend,
    getLiveComposerSegments,
    isEmptySession,
    workspaceSwitchPending,
  ]);

  const confirmBranchCheckoutAndSend = useCallback(() => {
    void (async () => {
      const pending = pendingComposerSendRef.current;
      const selectedBranch = composerGit?.selectedBranch ?? composerGit?.branch;
      if (!pending || !selectedBranch) {
        setBranchCheckoutDialogOpen(false);
        return;
      }

      const result = await checkoutBranchForComposer(selectedBranch);
      if (result.ok) {
        pendingComposerSendRef.current = null;
        setBranchCheckoutBlockedByChanges(false);
        setBranchCheckoutDialogOpen(false);
        dispatchComposerSend(pending);
        return;
      }

      if (result.reason === "local-changes") {
        setBranchCheckoutBlockedByChanges(true);
      }
    })();
  }, [checkoutBranchForComposer, composerGit, dispatchComposerSend]);

  const discardBranchChangesAndCheckoutSend = useCallback(() => {
    void (async () => {
      const pending = pendingComposerSendRef.current;
      const selectedBranch = composerGit?.selectedBranch ?? composerGit?.branch;
      if (!pending || !selectedBranch) {
        setBranchCheckoutDialogOpen(false);
        return;
      }

      const result = await checkoutBranchForComposer(selectedBranch, { discardLocalChanges: true });
      if (!result.ok) {
        return;
      }

      pendingComposerSendRef.current = null;
      setBranchCheckoutBlockedByChanges(false);
      setBranchCheckoutDialogOpen(false);
      dispatchComposerSend(pending);
    })();
  }, [checkoutBranchForComposer, composerGit, dispatchComposerSend]);

  const handleBranchCheckoutDialogOpenChange = useCallback((open: boolean) => {
    setBranchCheckoutDialogOpen(open);
    if (!open) {
      pendingComposerSendRef.current = null;
      setBranchCheckoutBlockedByChanges(false);
    }
  }, []);

  const submitApprovalAllowShortcut = useCallback(() => {
    void runtime.submitApproval(
      { kind: "allow" },
      isPaneIsolated ? paneSessionId : undefined,
      pendingApproval?.requestId,
    );
  }, [runtime, isPaneIsolated, paneSessionId, pendingApproval]);

  const handleComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (event.defaultPrevented) {
        return;
      }
      if (
        pendingApproval &&
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.nativeEvent.isComposing &&
        event.nativeEvent.keyCode !== 229 &&
        runtime.busyAction !== "approve"
      ) {
        if (hasComposerDraftContent(getLiveComposerSegments(), composerLocalFileAttachments)) {
          return;
        }
        event.preventDefault();
        submitApprovalAllowShortcut();
      }
    },
    [
      composerLocalFileAttachments,
      getLiveComposerSegments,
      pendingApproval,
      runtime,
      submitApprovalAllowShortcut,
    ],
  );

  // Pane-level Enter → Allow: fires for any focus inside this pane (blank areas focus the pane
  // shell). Structural containment keeps split panes isolated — a keydown in a sibling pane
  // never reaches this handler. Interactive descendants keep their native Enter behavior; the
  // composer input and the approval guidance textarea preventDefault first.
  const handlePaneKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (
        event.defaultPrevented ||
        !pendingApproval ||
        event.key !== "Enter" ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        runtime.busyAction === "approve"
      ) {
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="link"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      submitApprovalAllowShortcut();
    },
    [pendingApproval, runtime, submitApprovalAllowShortcut],
  );

  return {
    workspaceSwitchPending,
    branchCheckoutDialogOpen,
    branchCheckoutBlockedByChanges,
    handleBranchCheckoutDialogOpenChange,
    submitComposerMessage,
    confirmBranchCheckoutAndSend,
    discardBranchChangesAndCheckoutSend,
    handleComposerKeyDown,
    handlePaneKeyDown,
  };
}

function hasComposerDraftContent(
  segments: RichSegment[],
  localFileAttachments: readonly ComposerLocalFileAttachmentView[],
): boolean {
  return (
    !isComposerPlainEmpty(segmentsToPlainText(segments)) ||
    localFileAttachments.length > 0 ||
    hasInlineAttachmentChipSegments(segments) ||
    hasSkillSegment(segments)
  );
}
