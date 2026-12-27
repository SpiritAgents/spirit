import type { FileSnippetAttachment } from "@spiritagent/ui/composer";
import { useCallback, useLayoutEffect, useMemo, useRef, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";

import { MarkdownMessage } from "@/components/markdown-message";
import type {
  ReadLocalImagePreview,
  ReadLocalVideoPreview,
} from "@/components/tool-call/tool-call-types";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { FileDomSelectionMenu } from "@/components/workspace-file-selection-menu";
import {
  WorkspaceMarkdownLinkProvider,
  useWorkspaceMarkdownLinkClick,
  type WorkspaceMarkdownLinkClickHandler,
} from "@/components/workspace-markdown-link-context";
import type { HostApi } from "@/host-api";
import { installContainedSelectAll } from "@spiritagent/ui/rendering/contained-text-selection";
import { isMarkdownLocalPathUrl } from "@spiritagent/ui/rendering/markdown-local-url";
import { desktopTranslucencyFileDetailSurfaceClass } from "@/lib/desktop-translucency-surface";
import { tryHandleMarkdownWorkspaceLink } from "@/lib/markdown-workspace-link";
import { cn } from "@spiritagent/ui/cn";
import type {
  EditorFileRevealLocation,
  WorkspaceEditorViewMode,
} from "@/lib/workspace-editor-navigation";
import {
  resolveMarkdownPreviewImageAllowedRootDir,
  resolveMarkdownPreviewImageBaseDir,
  scrollAreaViewport,
} from "./helpers";
import type { SelectedEntry } from "./types";

export type WorkspaceFilesMarkdownPreviewProps = {
  api: HostApi | null;
  selectedEntry: SelectedEntry;
  workspaceRoot: string;
  draftText: string;
  selectedPath: string;
  useTranslucency: boolean;
  selectionEnabled: boolean;
  readManagedImagePreviewDataUrl?: (reference: string) => Promise<string | null>;
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview;
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview;
  onOpenWorkspaceFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onOpenWorkspaceFileInNewTab?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode; reveal?: EditorFileRevealLocation },
  ) => void;
  onRevealDirectory: (relativePath: string) => void;
  onFileSnippetAddToThread?: (attachment: FileSnippetAttachment) => void;
};

export function WorkspaceFilesMarkdownPreview({
  api,
  selectedEntry,
  workspaceRoot,
  draftText,
  selectedPath,
  useTranslucency,
  selectionEnabled,
  readManagedImagePreviewDataUrl,
  readLocalImagePreviewDataUrl,
  readLocalVideoPreviewUrl,
  onOpenWorkspaceFile,
  onOpenWorkspaceFileInNewTab,
  onRevealDirectory,
  onFileSnippetAddToThread,
}: WorkspaceFilesMarkdownPreviewProps) {
  const { t } = useTranslation();
  const parentMarkdownLinkClick = useWorkspaceMarkdownLinkClick();
  const previewScrollRef = useRef<ComponentRef<typeof ScrollArea>>(null);
  const previewRootRef = useRef<HTMLElement | null>(null);

  const markdownPreviewImageBaseDir = useMemo(
    () => resolveMarkdownPreviewImageBaseDir(selectedEntry, workspaceRoot),
    [selectedEntry, workspaceRoot],
  );
  const markdownPreviewImageAllowedRootDir = useMemo(
    () =>
      resolveMarkdownPreviewImageAllowedRootDir(
        selectedEntry,
        workspaceRoot,
        markdownPreviewImageBaseDir,
      ),
    [markdownPreviewImageBaseDir, selectedEntry, workspaceRoot],
  );

  useLayoutEffect(() => {
    const viewport = scrollAreaViewport(previewScrollRef.current);
    previewRootRef.current = viewport;
    if (!viewport) {
      return;
    }
    const cleanup = installContainedSelectAll(viewport);
    return () => {
      cleanup();
      previewRootRef.current = null;
    };
  }, []);

  const onMarkdownPreviewLinkClick: WorkspaceMarkdownLinkClickHandler = useCallback(
    (href, event) => {
      // A rejected relative path must not be retried against the parent's workspace base.
      if (!isMarkdownLocalPathUrl(href) && !/^file:/iu.test(href.trim())) {
        return parentMarkdownLinkClick?.(href, event) ?? false;
      }
      tryHandleMarkdownWorkspaceLink(
        href,
        {
          openWorkspaceFileInNewTab: (relativePath, options) => {
            if (onOpenWorkspaceFileInNewTab) {
              onOpenWorkspaceFileInNewTab(relativePath, options);
              return;
            }
            onOpenWorkspaceFile?.(relativePath, options);
          },
          revealWorkspaceDirectory: onRevealDirectory,
          statHostTextFile: api ? (absolutePath) => api.statHostTextFile(absolutePath) : undefined,
        },
        {
          baseDir: markdownPreviewImageBaseDir,
          workspaceRoot,
        },
      );
      return true;
    },
    [
      api,
      markdownPreviewImageBaseDir,
      onOpenWorkspaceFile,
      onOpenWorkspaceFileInNewTab,
      onRevealDirectory,
      parentMarkdownLinkClick,
      workspaceRoot,
    ],
  );

  return (
    <>
      <ScrollArea
        ref={previewScrollRef}
        overscroll="contain"
        className={cn(
          "h-full min-h-0 w-full",
          desktopTranslucencyFileDetailSurfaceClass(useTranslucency),
        )}
      >
        <div className="mx-auto flex min-h-full w-full max-w-4xl flex-col px-4 py-4 sm:px-6">
          {draftText.trim() ? (
            <WorkspaceMarkdownLinkProvider onLinkClick={onMarkdownPreviewLinkClick}>
              <MarkdownMessage
                content={draftText}
                className="text-sm"
                allowHtml
                singleLineBreaks={false}
                readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
                readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
                readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
                localImageBaseDir={markdownPreviewImageBaseDir}
                localImageAllowedRootDir={markdownPreviewImageAllowedRootDir}
              />
            </WorkspaceMarkdownLinkProvider>
          ) : (
            <div
              className={cn(
                "flex min-h-[8rem] items-center justify-center rounded-md border border-dashed border-border/50 px-4 text-center text-xs text-muted-foreground",
                desktopTranslucencyFileDetailSurfaceClass(useTranslucency),
              )}
            >
              {t("workspace.emptyMarkdownDoc")}
            </div>
          )}
        </div>
      </ScrollArea>
      {selectionEnabled ? (
        <FileDomSelectionMenu
          rootRef={previewRootRef}
          filePath={selectedPath}
          onFileSnippetAddToThread={onFileSnippetAddToThread}
        />
      ) : null}
    </>
  );
}
