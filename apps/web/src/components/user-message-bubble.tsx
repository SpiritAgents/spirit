import { createElement, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { GitCommit } from "@spiritagent/icons/git-commit";
import { GitMerge } from "@spiritagent/icons/git-merge";
import { PullRequest } from "@spiritagent/icons/pull-request";
import { PullRequestClosed } from "@spiritagent/icons/pull-request-closed";
import { PullRequestDraft } from "@spiritagent/icons/pull-request-draft";
import {
  MessageCircle,
  MessageCircleMore,
  PenTool,
  RotateCcw,
  Terminal,
  FileText,
} from "lucide-react";

import { BROWSER_ELEMENT_CHIP_ICON_CLASS } from "@spiritagent/ui/composer";
import { ComposerLocalFileStrip } from "@spiritagent/ui/composer";
import { useLocalFileAttachmentPreviews } from "@/hooks/useLocalFileAttachmentPreviews";
import {
  isAttachmentOnlyDisplayText,
  localFileAttachmentsSnapshotKey,
  mergeComposerAttachmentViews,
  normalizeSlashPath,
  snapshotsToComposerAttachmentViews,
  uploadOnlyLocalFileAttachmentSnapshots,
  type ComposerLocalFileAttachmentView,
} from "@spiritagent/ui/composer";
import {
  parseMessageContentParts,
  trimMessageTextAroundElements,
  type MessageContentPart,
} from "@spiritagent/ui/composer";
import {
  alignChipNavigateMetaToParts,
  isNavigableComposerChipKind,
  type ComposerChipNavigateMeta,
} from "@/lib/composer-chip-navigate-meta";
import {
  formatGitCommitChipLabel,
  formatGitCommitChipTitle,
  GIT_COMMIT_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import {
  formatPrDiffChipLabel,
  formatPrDiffChipTitle,
  PR_DIFF_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import {
  formatFileSnippetChipLabel,
  formatFileSnippetChipTitle,
  FILE_SNIPPET_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import {
  formatTerminalChipLabel,
  formatTerminalChipTitle,
  TERMINAL_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import {
  formatMessageQuoteChipLabel,
  formatMessageQuoteChipTitle,
  MESSAGE_QUOTE_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import type { PullRequestChipStatus } from "@spiritagent/ui/composer";
import { MESSAGE_BUBBLE_CHIP_CLASS } from "@spiritagent/ui/composer";
import { workspaceFileBasename } from "@spiritagent/ui/rendering/file-picker-path";
import {
  resolveWorkspaceFileChipPresentation,
  WORKSPACE_FILE_CHIP_ICON_CLASS,
} from "@spiritagent/ui/composer";
import { SkillChip } from "@spiritagent/ui/composer";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import {
  WORKSPACE_FILE_ICON_CHIP_CLASS,
  WORKSPACE_FILE_ICON_CHIP_SIZE_PX,
} from "@spiritagent/ui/composer";
import { cn } from "@spiritagent/ui/cn";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { NavigableChipShell } from "@/contexts/composer-chip-navigate-context";
import { ChipLabel } from "@spiritagent/ui/composer";
import { UserMessageCollapse } from "@/components/user-message-collapse";
import { MessageSenderLine } from "@/components/message-sender-line";

function sourceTabIdFields(
  meta: ComposerChipNavigateMeta | undefined,
): { sourceTabId: string } | Record<string, never> {
  const sourceTabId = meta?.sourceTabId?.trim();
  return sourceTabId ? { sourceTabId } : {};
}

function ElementCard({
  tagName,
  url,
  navigateMeta,
}: {
  tagName: string;
  url: string;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "element",
        pageUrl: url,
        ...sourceTabIdFields(navigateMeta),
      }}
      title={url}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <PenTool
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, BROWSER_ELEMENT_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>{`<${tagName}>`}</ChipLabel>
    </NavigableChipShell>
  );
}

function WorkspaceFileCard({
  path,
  navigateMeta,
}: {
  path: string;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  const normalized = path.replace(/\\/gu, "/");
  const presentation = resolveWorkspaceFileChipPresentation(normalized);
  return (
    <NavigableChipShell
      target={{
        kind: "workspaceFile",
        path: normalized,
        ...sourceTabIdFields(navigateMeta),
      }}
      title={normalized}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <WorkspaceFileIcon
        path={presentation.iconPath}
        kind={presentation.iconKind}
        size={WORKSPACE_FILE_ICON_CHIP_SIZE_PX}
        colorMode="inherit"
        className={cn("shrink-0", presentation.iconClass)}
      />
      <ChipLabel>{workspaceFileBasename(normalized)}</ChipLabel>
    </NavigableChipShell>
  );
}

function SessionReferenceCard({ path, title }: { path: string; title: string }) {
  const label = title.trim() || path;
  return (
    <NavigableChipShell
      target={{ kind: "sessionReference", transcriptPath: path }}
      title={path}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      aria-label={label}
      trailingSpacer={false}
    >
      <MessageCircle
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, WORKSPACE_FILE_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>{label}</ChipLabel>
    </NavigableChipShell>
  );
}

function prDiffStatusIcon(status: PullRequestChipStatus) {
  switch (status) {
    case "closed":
      return PullRequestClosed;
    case "draft":
      return PullRequestDraft;
    case "merged":
      return GitMerge;
    case "open":
    default:
      return PullRequest;
  }
}

function PrDiffCard({
  part,
  navigateMeta,
}: {
  part: Extract<MessageContentPart, { kind: "prDiff" }>;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "prDiff",
        prUrl: part.prUrl,
        ...sourceTabIdFields(navigateMeta),
      }}
      title={formatPrDiffChipTitle({
        id: "",
        prUrl: part.prUrl,
        filename: part.filename,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        diffText: part.diffText,
        status: part.status,
      })}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      {createElement(prDiffStatusIcon(part.status), {
        className: cn(WORKSPACE_FILE_ICON_CHIP_CLASS, PR_DIFF_CHIP_ICON_CLASS),
        "aria-hidden": true,
        strokeWidth: 1.75,
      })}
      <ChipLabel>{formatPrDiffChipLabel(part.filename, part.lineStart, part.lineEnd)}</ChipLabel>
    </NavigableChipShell>
  );
}

function TerminalCard({
  part,
  navigateMeta,
}: {
  part: Extract<MessageContentPart, { kind: "terminalSnippet" }>;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "terminalSnippet",
        ...sourceTabIdFields(navigateMeta),
      }}
      title={formatTerminalChipTitle({
        id: "",
        terminalName: part.terminalName,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        selectedText: part.selectedText,
      })}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <Terminal
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, TERMINAL_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>
        {formatTerminalChipLabel(part.terminalName, part.lineStart, part.lineEnd)}
      </ChipLabel>
    </NavigableChipShell>
  );
}

function FileSnippetCard({
  part,
  navigateMeta,
}: {
  part: Extract<MessageContentPart, { kind: "fileSnippet" }>;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "fileSnippet",
        filePath: part.filePath,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        ...sourceTabIdFields(navigateMeta),
      }}
      title={formatFileSnippetChipTitle({
        id: "",
        filePath: part.filePath,
        lineStart: part.lineStart,
        lineEnd: part.lineEnd,
        selectedText: part.selectedText,
      })}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <FileText
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, FILE_SNIPPET_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>
        {formatFileSnippetChipLabel(part.filePath, part.lineStart, part.lineEnd)}
      </ChipLabel>
    </NavigableChipShell>
  );
}

function MessageQuoteCard({
  part,
  navigateMeta,
}: {
  part: Extract<MessageContentPart, { kind: "messageQuote" }>;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "messageQuote",
        quoteSessionId: navigateMeta?.quoteSessionId,
        quoteMessageId: navigateMeta?.quoteMessageId,
        quoteOrigin: navigateMeta?.quoteOrigin,
      }}
      title={formatMessageQuoteChipTitle({ selectedText: part.selectedText })}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <MessageCircleMore
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, MESSAGE_QUOTE_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>{formatMessageQuoteChipLabel(part.selectedText)}</ChipLabel>
    </NavigableChipShell>
  );
}

function GitCommitCard({
  part,
  navigateMeta,
}: {
  part: Extract<MessageContentPart, { kind: "gitCommit" }>;
  navigateMeta?: ComposerChipNavigateMeta;
}) {
  return (
    <NavigableChipShell
      target={{
        kind: "gitCommit",
        ...sourceTabIdFields(navigateMeta),
      }}
      title={formatGitCommitChipTitle({
        id: "",
        oid: part.oid,
        subject: part.subject,
        author: part.author,
        authoredAt: part.authoredAt,
        fullMessage: part.fullMessage,
      })}
      className={MESSAGE_BUBBLE_CHIP_CLASS}
      trailingSpacer={false}
    >
      <GitCommit
        className={cn(WORKSPACE_FILE_ICON_CHIP_CLASS, GIT_COMMIT_CHIP_ICON_CLASS)}
        aria-hidden
        strokeWidth={1.75}
      />
      <ChipLabel>{formatGitCommitChipLabel(part.subject)}</ChipLabel>
    </NavigableChipShell>
  );
}

function isInlineChipPart(part: MessageContentPart | null | undefined): part is Extract<
  MessageContentPart,
  {
    kind:
      | "element"
      | "workspaceFile"
      | "sessionReference"
      | "prDiff"
      | "gitCommit"
      | "terminalSnippet"
      | "fileSnippet"
      | "messageQuote"
      | "skill";
  }
> {
  return (
    part?.kind === "element" ||
    part?.kind === "workspaceFile" ||
    part?.kind === "sessionReference" ||
    part?.kind === "skill" ||
    part?.kind === "prDiff" ||
    part?.kind === "gitCommit" ||
    part?.kind === "terminalSnippet" ||
    part?.kind === "fileSnippet" ||
    part?.kind === "messageQuote"
  );
}

type ReadLocalImagePreview = (filePath: string) => Promise<string | null>;
type SaveLocalImageAs = (filePath: string) => Promise<boolean>;

type UserMessageBubbleProps = {
  message: ConversationMessageSnapshot;
  /** Unique across threads. Message ids are not. */
  collapseKey: string;
  userBubbleClassName: string;
  canStartRewind: boolean;
  queued?: boolean;
  onRewindStart(): void;
  readLocalImagePreviewDataUrl: ReadLocalImagePreview;
  saveLocalImageAs?: SaveLocalImageAs;
};

export function UserMessageBubble({
  message,
  collapseKey,
  userBubbleClassName,
  canStartRewind,
  queued = false,
  onRewindStart,
  readLocalImagePreviewDataUrl,
  saveLocalImageAs,
}: UserMessageBubbleProps) {
  const { t } = useTranslation();
  const contentParts = useMemo(() => parseMessageContentParts(message.content), [message.content]);
  const alignedMeta = useMemo(
    () => alignChipNavigateMetaToParts(contentParts, message.chipNavigateMeta),
    [contentParts, message.chipNavigateMeta],
  );
  const partsWithMeta = useMemo(() => {
    return contentParts.map((part, index) => {
      if (!isNavigableComposerChipKind(part.kind)) {
        return { part, meta: undefined };
      }
      const chipIndex = contentParts
        .slice(0, index)
        .filter((candidate) => isNavigableComposerChipKind(candidate.kind)).length;
      return { part, meta: alignedMeta?.[chipIndex] };
    });
  }, [alignedMeta, contentParts]);
  // `@` workspace-file references render as inline chips; their attachment snapshots are
  // attributed by matching the chip-recorded path and excluded from the upload card strip.
  const referencedFilePathKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const part of contentParts) {
      if (part.kind === "workspaceFile") {
        keys.add(normalizeSlashPath(part.path));
      }
    }
    return keys;
  }, [contentParts]);
  const uploadAttachmentSnapshots = useMemo(
    () =>
      uploadOnlyLocalFileAttachmentSnapshots(message.localFileAttachments, referencedFilePathKeys),
    [message.localFileAttachments, referencedFilePathKeys],
  );
  const attachmentSnapshotKey = localFileAttachmentsSnapshotKey(uploadAttachmentSnapshots);
  const initialViews = useMemo(
    () => snapshotsToComposerAttachmentViews(uploadAttachmentSnapshots),
    [uploadAttachmentSnapshots],
  );
  const [attachmentViews, setAttachmentViews] =
    useState<ComposerLocalFileAttachmentView[]>(initialViews);
  const attachmentStateKey = `${message.id}\u0000${attachmentSnapshotKey}`;
  const [previousAttachmentStateKey, setPreviousAttachmentStateKey] = useState(attachmentStateKey);
  if (previousAttachmentStateKey !== attachmentStateKey) {
    setPreviousAttachmentStateKey(attachmentStateKey);
    setAttachmentViews((previous) => mergeComposerAttachmentViews(previous, initialViews));
  }

  useLocalFileAttachmentPreviews(attachmentViews, setAttachmentViews, readLocalImagePreviewDataUrl);
  const visibleText = contentParts
    .filter((p) => p.kind === "text")
    .map((p) => p.value)
    .join("");
  const showText =
    (visibleText.trim().length > 0 ||
      contentParts.some(
        (p) =>
          p.kind === "element" ||
          p.kind === "workspaceFile" ||
          p.kind === "sessionReference" ||
          p.kind === "skill" ||
          p.kind === "prDiff" ||
          p.kind === "gitCommit" ||
          p.kind === "terminalSnippet" ||
          p.kind === "fileSnippet" ||
          p.kind === "messageQuote",
      )) &&
    !isAttachmentOnlyDisplayText(message.content, uploadAttachmentSnapshots);
  const hasAttachments = attachmentViews.length > 0;

  if (!showText && !hasAttachments) {
    return null;
  }

  const bubbleClassName = cn(
    userBubbleClassName,
    queued && "opacity-60",
    canStartRewind &&
      "cursor-pointer transition-colors hover:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none dark:hover:bg-muted/80",
  );

  const handleRewindClick = (event: MouseEvent<HTMLDivElement>) => {
    if (typeof window !== "undefined" && window.getSelection()?.toString().trim()) {
      return;
    }
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("a, button, [role='button']") !== event.currentTarget
    ) {
      return;
    }
    onRewindStart();
  };

  const handleRewindKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.target !== event.currentTarget ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onRewindStart();
    }
  };

  const rewindActionLabel = canStartRewind ? t("app.editAndRewindMessage") : undefined;

  return (
    <div className="flex w-full flex-col items-end gap-1.5">
      {message.sender?.kind === "thread" ? <MessageSenderLine sender={message.sender} /> : null}
      {hasAttachments ? (
        <div className={cn("w-full", !showText && queued && "opacity-60")}>
          <ComposerLocalFileStrip
            readOnly
            attachments={attachmentViews}
            className="flex flex-wrap justify-end gap-1.5"
            saveLocalImageAs={saveLocalImageAs}
          />
        </div>
      ) : null}
      {!showText && hasAttachments && canStartRewind ? (
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-canvas-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          aria-label={rewindActionLabel}
          onClick={onRewindStart}
        >
          <RotateCcw className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
          <span>{rewindActionLabel}</span>
        </button>
      ) : null}
      {showText ? (
        <div
          data-spirit-surface="message-bubble"
          className={cn(bubbleClassName, "max-w-full min-w-0")}
          role={canStartRewind ? "button" : undefined}
          tabIndex={canStartRewind ? 0 : undefined}
          aria-label={rewindActionLabel}
          onClick={canStartRewind ? handleRewindClick : undefined}
          onKeyDown={canStartRewind ? handleRewindKeyDown : undefined}
        >
          <UserMessageCollapse key={collapseKey} stateKey={collapseKey} text={message.content}>
            <pre
              dir="auto"
              className="m-0 max-w-full min-w-0 whitespace-pre-wrap font-sans text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]"
            >
              {partsWithMeta.map(({ part, meta }, i) => {
                if (part.kind === "element") {
                  return (
                    <ElementCard
                      key={i}
                      tagName={part.tagName}
                      url={part.url}
                      navigateMeta={meta}
                    />
                  );
                }
                if (part.kind === "workspaceFile") {
                  return <WorkspaceFileCard key={i} path={part.path} navigateMeta={meta} />;
                }
                if (part.kind === "sessionReference") {
                  return <SessionReferenceCard key={i} path={part.path} title={part.title} />;
                }
                if (part.kind === "skill") {
                  return <SkillChip key={i} alias={part.alias} variant="message" />;
                }
                if (part.kind === "prDiff") {
                  return <PrDiffCard key={i} part={part} navigateMeta={meta} />;
                }
                if (part.kind === "gitCommit") {
                  return <GitCommitCard key={i} part={part} navigateMeta={meta} />;
                }
                if (part.kind === "terminalSnippet") {
                  return <TerminalCard key={i} part={part} navigateMeta={meta} />;
                }
                if (part.kind === "fileSnippet") {
                  return <FileSnippetCard key={i} part={part} navigateMeta={meta} />;
                }
                if (part.kind === "messageQuote") {
                  return <MessageQuoteCard key={i} part={part} navigateMeta={meta} />;
                }
                const prev = i > 0 ? contentParts[i - 1] : null;
                const next = i < contentParts.length - 1 ? contentParts[i + 1] : null;
                const display = trimMessageTextAroundElements(part.value, {
                  afterElement: isInlineChipPart(prev),
                  beforeElement: isInlineChipPart(next),
                });
                return display;
              })}
            </pre>
          </UserMessageCollapse>
        </div>
      ) : null}
    </div>
  );
}
