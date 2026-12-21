import { useRef } from "react";
import { emptySegments, type ComposerRichInputHandle } from "@spiritagent/ui/composer";
import type { ComposerDockSectionProps } from "@/components/conversation/conversation-view";

export function useComposerDockFixture(
  overrides: Partial<ComposerDockSectionProps>,
): ComposerDockSectionProps {
  const richInputRef = useRef<ComposerRichInputHandle | null>(null);
  return {
    composerDockRef: () => {},
    doodleText: "",
    showWorkspaceBindingControls: false,
    composerSegments: emptySegments(),
    onComposerSegmentsChange: () => {},
    composerLocalFileAttachments: [],
    onComposerLocalFileAttachmentsChange: () => {},
    commitBusy: false,
    rewindWarnings: [],
    showPendingApprovalInComposer: false,
    pendingApproval: undefined,
    showPendingQuestionsInComposer: false,
    pendingQuestions: undefined,
    composerPlaceholder: "Ask anything",
    composerCanSend: false,
    composerHasPayload: false,
    composerBusy: false,
    conversationInterruptible: false,
    composerBrowserElementAttachments: [],
    onComposerBrowserElementAttachmentsChange: () => {},
    onSubmitComposerMessage: () => {},
    composerRichInputRef: richInputRef,
    onMessageQuoteAddToThread: () => {},
    onComposerKeyDown: () => {},
    onComposerCursorCodeUnitsChange: () => {},
    onInsertMentionTrigger: () => {},
    onPickLocalFileFromPalette: () => {},
    onInsertCommandTriggerFromPalette: () => {},
    onRemoveLocalFileAttachment: () => {},
    onComposerPaste: () => {},
    onComposerDragOver: () => {},
    onComposerDrop: () => {},
    onOpenGitTab: () => {},
    ...overrides,
  };
}
