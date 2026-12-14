import {
  useCallback,
  type ClipboardEvent as ReactClipboardEvent,
  type Dispatch,
  type DragEvent as ReactDragEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  appendComposerLocalFileAttachment,
  normalizeSlashPath,
  removeComposerLocalFileAttachment,
  type BrowserElementAttachment,
  type ComposerLocalFileAttachmentView,
  type ComposerRichInputHandle,
  type FileSnippetAttachment,
  type GitCommitAttachment,
  type MessageQuoteAttachment,
  type PrDiffAttachment,
  type TerminalSnippetAttachment,
} from "@spiritagent/ui/composer";
import { getElectronShellBridge } from "@/adapters/electron";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { resolveComposerClipboardPasteAction } from "@/lib/composer-clipboard-paste";
import {
  isComposerFileDropAccepted,
  resolveComposerDropAbsolutePaths,
  resolveComposerDropEffect,
} from "@/lib/composer-file-drop";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export interface UseComposerAttachmentsOptions {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  activeSessionReadOnly: boolean;
  composerRichInputRef: RefObject<ComposerRichInputHandle | null>;
  setComposerLocalFileAttachments: Dispatch<SetStateAction<ComposerLocalFileAttachmentView[]>>;
  ensureConversationSurface: () => void;
}

export function useComposerAttachments({
  runtime,
  snapshot,
  activeSessionReadOnly,
  composerRichInputRef,
  setComposerLocalFileAttachments,
  ensureConversationSurface,
}: UseComposerAttachmentsOptions) {
  const removeLocalFileAttachment = useCallback(
    (path: string) => {
      removeComposerLocalFileAttachment(setComposerLocalFileAttachments, path);
    },
    [setComposerLocalFileAttachments],
  );

  const attachLocalFilePath = useCallback(
    async (filePath: string) => {
      const route = await runtime.classifyLocalFileComposerRoute(filePath);
      if (route === "media") {
        appendComposerLocalFileAttachment(setComposerLocalFileAttachments, filePath, {
          onAfterAttach: () => {
            queueMicrotask(() => {
              composerRichInputRef.current?.focus();
            });
          },
        });
        return;
      }
      composerRichInputRef.current?.insertWorkspaceFileAtCaret(normalizeSlashPath(filePath));
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef, runtime, setComposerLocalFileAttachments],
  );

  const handleBrowserElementPicked = useCallback(
    async (attachment: BrowserElementAttachment) => {
      composerRichInputRef.current?.insertAttachment(attachment);
      const base64 = attachment.screenshotDataUrl.replace(/^data:image\/png;base64,/, "");
      const shell = getElectronShellBridge();
      if (shell) {
        const filePath = await shell.ingestBrowserElementScreenshot(base64);
        if (filePath) {
          void attachLocalFilePath(filePath);
        }
      }
    },
    [attachLocalFilePath, composerRichInputRef],
  );

  const handlePrDiffAddToThread = useCallback(
    (attachment: PrDiffAttachment) => {
      composerRichInputRef.current?.insertPrDiffAttachment(attachment);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef],
  );

  const handleGitCommitAddToThread = useCallback(
    (attachment: GitCommitAttachment) => {
      ensureConversationSurface();
      composerRichInputRef.current?.insertGitCommitAttachment(attachment);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef, ensureConversationSurface],
  );

  const handleTerminalAddToThread = useCallback(
    (attachment: TerminalSnippetAttachment) => {
      composerRichInputRef.current?.insertTerminalSnippet(attachment);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef],
  );

  const handleFileSnippetAddToThread = useCallback(
    (attachment: FileSnippetAttachment) => {
      composerRichInputRef.current?.insertFileSnippet(attachment);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef],
  );

  const handleMessageQuoteAddToThread = useCallback(
    (attachment: MessageQuoteAttachment) => {
      composerRichInputRef.current?.insertMessageQuote(attachment);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef],
  );

  const handleWorkspaceFileAddToThread = useCallback(
    (relativePath: string, sourceTabId?: string) => {
      ensureConversationSurface();
      composerRichInputRef.current?.insertWorkspaceFileAtCaret(relativePath, sourceTabId);
      composerRichInputRef.current?.focus();
    },
    [composerRichInputRef, ensureConversationSurface],
  );

  const pickLocalFileFromPalette = useCallback(() => {
    void runtime.pickLocalFile().then(async (filePaths) => {
      for (const filePath of filePaths ?? []) {
        await attachLocalFilePath(filePath);
      }
    });
  }, [attachLocalFilePath, runtime]);

  const handleComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron") {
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
            await attachLocalFilePath(filePath);
          }
        })();
        return;
      }

      void runtime.ingestClipboardImage().then((filePath) => {
        if (filePath) {
          void attachLocalFilePath(filePath);
        }
      });
    },
    [activeSessionReadOnly, attachLocalFilePath, runtime],
  );

  const handleComposerDragOver = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron") {
        return;
      }
      if (!isComposerFileDropAccepted(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = resolveComposerDropEffect(event.dataTransfer);
    },
    [activeSessionReadOnly, runtime.hostKind],
  );

  const handleComposerDrop = useCallback(
    (event: ReactDragEvent<HTMLElement>) => {
      if (activeSessionReadOnly || runtime.hostKind !== "electron") {
        return;
      }
      if (!isComposerFileDropAccepted(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      const paths = resolveComposerDropAbsolutePaths(event, {
        workspaceRoot: snapshot?.workspaceRoot ?? "",
        getPathForFile: runtime.getPathForDroppedFile,
      });
      for (const filePath of paths) {
        void attachLocalFilePath(filePath);
      }
    },
    [
      activeSessionReadOnly,
      attachLocalFilePath,
      runtime.getPathForDroppedFile,
      runtime.hostKind,
      snapshot?.workspaceRoot,
    ],
  );

  return {
    removeLocalFileAttachment,
    handleBrowserElementPicked,
    handlePrDiffAddToThread,
    handleGitCommitAddToThread,
    handleTerminalAddToThread,
    handleFileSnippetAddToThread,
    handleMessageQuoteAddToThread,
    handleWorkspaceFileAddToThread,
    pickLocalFileFromPalette,
    handleComposerPaste,
    handleComposerDragOver,
    handleComposerDrop,
  };
}
