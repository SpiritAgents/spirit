import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
} from "react";

import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { segmentsToMessageText } from "@spiritagent/ui/composer";
import { useLocalFileAttachmentPreviews } from "@/hooks/useLocalFileAttachmentPreviews";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import { messageContentToRichSegments } from "@spiritagent/ui/composer";
import { applyChipNavigateMeta, extractChipNavigateMeta } from "@/lib/composer-chip-navigate-meta";
import {
  composerAttachmentViewFromPath,
  isAttachmentOnlyDisplayText,
  normalizeSlashPath as normalizeAttachmentPath,
  snapshotsToComposerAttachmentViews,
} from "@spiritagent/ui/composer";
import { getElectronShellBridge } from "@/adapters/electron";
import { canStartMessageRewind } from "@/lib/message-rewind-eligibility";
import { resolveComposerClipboardPasteAction } from "@/lib/composer-clipboard-paste";
import {
  isComposerFileDropAccepted,
  resolveComposerDropAbsolutePaths,
  resolveComposerDropEffect,
} from "@/lib/composer-file-drop";
import type { ConversationMessageSnapshot, MessageRewindDraftState } from "@spiritagent/api/types";

type SubagentViewer = ReturnType<typeof useSubagentViewer>;

export type UseMessageRewindOptions = {
  runtime: DesktopRuntime;
  messages: readonly ConversationMessageSnapshot[];
  subagentViewer: SubagentViewer;
  messageRewindComposerEnabled: boolean;
  activeSessionReadOnly: boolean;
};

export function useMessageRewind({
  runtime,
  messages,
  subagentViewer,
  messageRewindComposerEnabled,
  activeSessionReadOnly,
}: UseMessageRewindOptions) {
  const [rewindDraft, setRewindDraft] = useState<MessageRewindDraftState | null>(null);
  const rewindRichInputRef = useRef<ComposerRichInputHandle | null>(null);

  useEffect(() => {
    if (rewindDraft && subagentViewer.active) {
      void subagentViewer.close();
    }
  }, [rewindDraft, subagentViewer]);

  useLocalFileAttachmentPreviews(
    rewindDraft?.localFileAttachments ?? [],
    (update) => {
      setRewindDraft((current) => {
        if (!current) {
          return current;
        }
        const localFileAttachments =
          typeof update === "function" ? update(current.localFileAttachments) : update;
        return { ...current, localFileAttachments };
      });
    },
    runtime.readLocalImagePreviewDataUrl,
  );

  if (rewindDraft) {
    const anchor = messages[rewindDraft.listIndex];
    const stillAvailable = anchor?.id === rewindDraft.messageId && anchor.canRewind === true;
    if (!stillAvailable) {
      setRewindDraft(null);
    }
  }

  const rewindFocusKey = rewindDraft ? `${rewindDraft.listIndex}:${rewindDraft.messageId}` : null;
  useLayoutEffect(() => {
    if (rewindFocusKey === null) {
      return;
    }
    const focus = () => rewindRichInputRef.current?.focusAtEnd();
    queueMicrotask(focus);
    requestAnimationFrame(focus);
  }, [rewindFocusKey]);

  const startMessageRewind = useCallback(
    (message: ConversationMessageSnapshot, listIndex: number) => {
      if (!canStartMessageRewind({ messageRewindComposerEnabled, message })) {
        return;
      }
      const rewindContent = isAttachmentOnlyDisplayText(
        message.content,
        message.localFileAttachments,
      )
        ? ""
        : message.content;
      const segments = applyChipNavigateMeta(
        messageContentToRichSegments(rewindContent, String(message.id)),
        message.chipNavigateMeta,
      );
      setRewindDraft({
        messageId: message.id,
        listIndex,
        segments,
        localFileAttachments: snapshotsToComposerAttachmentViews(message.localFileAttachments),
      });
    },
    [messageRewindComposerEnabled],
  );

  const submitMessageRewind = useCallback(() => {
    if (!rewindDraft) {
      return;
    }
    const wireText = segmentsToMessageText(rewindDraft.segments);
    const chipNavigateMeta = extractChipNavigateMeta(rewindDraft.segments);
    void runtime
      .rewindAndSubmitMessage({
        messageId: rewindDraft.messageId,
        text: wireText,
        ...(rewindDraft.localFileAttachments.length > 0
          ? { localFilePaths: rewindDraft.localFileAttachments.map((item) => item.path) }
          : {}),
        ...(chipNavigateMeta.length > 0 ? { chipNavigateMeta } : {}),
      })
      .then((ok) => {
        if (ok) {
          setRewindDraft(null);
        }
      });
  }, [rewindDraft, runtime]);

  const removeRewindLocalFileAttachment = useCallback((path: string) => {
    setRewindDraft((current) => {
      if (!current) {
        return current;
      }
      const localFileAttachments = current.localFileAttachments.filter(
        (item) => normalizeAttachmentPath(item.path) !== normalizeAttachmentPath(path),
      );
      return { ...current, localFileAttachments };
    });
  }, []);

  const attachRewindMediaFilePath = useCallback((filePath: string) => {
    setRewindDraft((current) => {
      if (!current) {
        return current;
      }
      const normalizedPath = normalizeAttachmentPath(filePath);
      if (
        current.localFileAttachments.some(
          (item) => normalizeAttachmentPath(item.path) === normalizedPath,
        )
      ) {
        return current;
      }
      return {
        ...current,
        localFileAttachments: [
          ...current.localFileAttachments,
          composerAttachmentViewFromPath(normalizedPath),
        ],
      };
    });
  }, []);

  const routeRewindLocalFilePath = useCallback(
    async (filePath: string) => {
      const route = await runtime.classifyLocalFileComposerRoute(filePath);
      if (route === "media") {
        attachRewindMediaFilePath(filePath);
        return;
      }
      rewindRichInputRef.current?.insertWorkspaceFileAtCaret(normalizeAttachmentPath(filePath));
      rewindRichInputRef.current?.focus();
    },
    [attachRewindMediaFilePath, runtime],
  );

  const pickRewindLocalFileFromPalette = useCallback(() => {
    void runtime.pickLocalFile().then(async (filePaths) => {
      for (const filePath of filePaths ?? []) {
        await routeRewindLocalFilePath(filePath);
      }
    });
  }, [routeRewindLocalFilePath, runtime]);

  const handleRewindComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron" || !rewindDraft) {
        return;
      }

      const action = resolveComposerClipboardPasteAction(event.clipboardData, {
        getPathForFile: runtime.getPathForDroppedFile,
        readClipboardFilePaths: () => getElectronShellBridge()?.readClipboardFilePaths() ?? [],
      });
      if (action.kind === "none") {
        return;
      }

      event.preventDefault();
      if (action.kind === "files") {
        void (async () => {
          for (const filePath of action.paths) {
            await routeRewindLocalFilePath(filePath);
          }
        })();
        return;
      }

      void runtime.ingestClipboardImage().then((filePath) => {
        if (filePath) {
          attachRewindMediaFilePath(filePath);
        }
      });
    },
    [
      activeSessionReadOnly,
      attachRewindMediaFilePath,
      rewindDraft,
      routeRewindLocalFilePath,
      runtime,
    ],
  );

  const handleRewindComposerDragOver = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron" || !rewindDraft) {
        return;
      }
      if (!isComposerFileDropAccepted(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = resolveComposerDropEffect(event.dataTransfer);
    },
    [activeSessionReadOnly, rewindDraft, runtime.hostKind],
  );

  const handleRewindComposerDrop = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron" || !rewindDraft) {
        return;
      }
      if (!isComposerFileDropAccepted(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      const paths = resolveComposerDropAbsolutePaths(event, {
        workspaceRoot: runtime.snapshot?.workspaceRoot ?? "",
        getPathForFile: runtime.getPathForDroppedFile,
      });
      for (const filePath of paths) {
        void routeRewindLocalFilePath(filePath);
      }
    },
    [
      activeSessionReadOnly,
      rewindDraft,
      routeRewindLocalFilePath,
      runtime.getPathForDroppedFile,
      runtime.hostKind,
      runtime.snapshot?.workspaceRoot,
    ],
  );

  return {
    rewindDraft,
    setRewindDraft,
    rewindRichInputRef,
    startMessageRewind,
    submitMessageRewind,
    removeRewindLocalFileAttachment,
    attachRewindLocalFilePath: routeRewindLocalFilePath,
    pickRewindLocalFileFromPalette,
    handleRewindComposerPaste,
    handleRewindComposerDragOver,
    handleRewindComposerDrop,
  };
}
