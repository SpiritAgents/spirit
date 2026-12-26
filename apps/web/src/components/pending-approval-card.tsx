import { X } from "@spiritagent/icons/x";
import { Check } from "@spiritagent/icons/check";
import { ArrowUp, CircleAlert, CornerDownLeft, ShieldCheck } from "lucide-react";
import { Suspense, useCallback, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  LazyChunkErrorBoundary,
  createRetryableLazy,
} from "@/components/lazy-chunk-error-boundary";
import {
  JsonToolArgumentsHighlight,
  ShellToolCommandHighlight,
} from "@/components/shell-tool-command-highlight";
import { APPROVAL_LEVEL_ICONS } from "@/components/approval-level-menu";
import {
  ComposerLabelsProvider,
  ComposerSendEnterKbd,
  useComposerLabels,
} from "@spiritagent/ui/composer";
import { Button } from "@spiritagent/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@spiritagent/ui/card";
import { Kbd } from "@spiritagent/ui/kbd";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { Textarea } from "@spiritagent/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { DESKTOP_FORM_INPUT_SHELL, DESKTOP_FORM_TEXTAREA_INNER } from "@/lib/desktop-chrome";
import {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
  desktopComposerSurfaceBackdropClass,
  desktopFloatingComposerSurfaceBackdropClass,
} from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { PendingToolApprovalSnapshot } from "@spiritagent/api/types";

const lazyDirectoryListPreview = createRetryableLazy(() =>
  import("@/components/directory-list-preview").then((mod) => ({
    default: mod.DirectoryListPreview,
  })),
);
const lazyFileContentPreviewFrame = createRetryableLazy(() =>
  import("@/components/file-content-preview-frame").then((mod) => ({
    default: mod.FileContentPreviewFrame,
  })),
);
const lazyFileDiffPreviewFrame = createRetryableLazy(() =>
  import("@/components/file-diff-preview-frame").then((mod) => ({
    default: mod.FileDiffPreviewFrame,
  })),
);
const LazyDirectoryListPreview = lazyDirectoryListPreview.Component;
const LazyFileContentPreviewFrame = lazyFileContentPreviewFrame.Component;
const LazyFileDiffPreviewFrame = lazyFileDiffPreviewFrame.Component;

type PendingApprovalCardProps = {
  pendingApproval: PendingToolApprovalSnapshot;
  approvalGuidance: string;
  approveBusy: boolean;
  useTranslucency?: boolean;
  surfaceAppearance?: "default" | "floating-frosted";
  /** Hides the hook reason note under the title (approval demo gallery toggle). */
  hideReasonNotes?: boolean;
  onApprovalGuidanceChange(value: string): void;
  onSubmitApproval(decision: {
    kind: "allow" | "deny" | "guidance";
    remember?: "session" | "config";
    userMessage?: string;
  }): void;
};

function ApprovalText({
  children,
  primary,
  relaxed,
}: {
  children: string;
  primary?: boolean;
  relaxed?: boolean;
}) {
  return (
    <CardDescription
      className={cn(
        "text-xs",
        relaxed ? "leading-relaxed" : "leading-normal",
        primary && "text-foreground",
      )}
    >
      <ScrollArea
        type="always"
        className="pe-3 [&>[data-slot=scroll-area-viewport]]:max-h-24 [&>[data-slot=scroll-area-viewport]]:overscroll-contain"
      >
        <div className="whitespace-pre-wrap wrap-anywhere">{children}</div>
      </ScrollArea>
    </CardDescription>
  );
}

export function PendingApprovalCard({
  pendingApproval,
  approvalGuidance,
  approveBusy,
  useTranslucency = false,
  surfaceAppearance = "default",
  hideReasonNotes = false,
  onApprovalGuidanceChange,
  onSubmitApproval,
}: PendingApprovalCardProps) {
  const { t } = useTranslation();
  const composerLabels = useComposerLabels();
  const [previewRetryEpoch, setPreviewRetryEpoch] = useState(0);
  const handleRetryPreviewChunk = useCallback(() => {
    lazyDirectoryListPreview.reset();
    lazyFileContentPreviewFrame.reset();
    lazyFileDiffPreviewFrame.reset();
    setPreviewRetryEpoch((epoch) => epoch + 1);
  }, []);
  const shellCommand = pendingApproval.shellCommand?.trim() || undefined;
  const approvalBoundaryKey = pendingApproval.requestId ?? pendingApproval.toolName;
  const toolCallArgumentsJson = pendingApproval.toolCallArgumentsJson?.trim() || undefined;
  const guidanceSendDisabled = approveBusy || approvalGuidance.trim().length === 0;
  const requestedApprovalLevel = pendingApproval.requestedApprovalLevel;
  const RequestedLevelIcon = requestedApprovalLevel
    ? APPROVAL_LEVEL_ICONS[requestedApprovalLevel]
    : ShieldCheck;
  const requestedLevelLabel =
    requestedApprovalLevel === "bypass-approval"
      ? t("composer.approvalBypass")
      : t("composer.approvalDefault");

  const handleGuidanceKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.defaultPrevented ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    ) {
      return;
    }
    event.preventDefault();
    if (!guidanceSendDisabled) {
      onSubmitApproval({ kind: "guidance", userMessage: approvalGuidance });
    }
  };

  const guidanceSendButton = (
    <Button
      type="button"
      size="icon-sm"
      variant="outline"
      className="h-auto w-8 self-stretch rounded-none border-0 border-s border-border/60 bg-transparent text-muted-foreground shadow-none hover:bg-canvas-hover hover:text-chrome-emphasis disabled:bg-transparent"
      onClick={() =>
        onSubmitApproval({
          kind: "guidance",
          userMessage: approvalGuidance,
        })
      }
      disabled={guidanceSendDisabled}
      aria-label={t("app.sendGuidance")}
    >
      <ArrowUp className="size-3.5" strokeWidth={2.25} aria-hidden />
    </Button>
  );

  return (
    <Card
      data-spirit-surface="pending-approval-card"
      className={cn(
        "gap-2 py-3 text-sm ring-0",
        surfaceAppearance === "floating-frosted" && "rounded-2xl",
        DESKTOP_COMPOSER_EDGE,
        DESKTOP_ELEVATION_SHADOW_SM,
        surfaceAppearance === "floating-frosted"
          ? desktopFloatingComposerSurfaceBackdropClass(useTranslucency)
          : desktopComposerSurfaceBackdropClass(useTranslucency),
      )}
    >
      <CardHeader className="gap-2 px-3 py-0">
        <CardTitle className="min-w-0 text-sm leading-tight wrap-anywhere">
          {pendingApproval.toolName}
        </CardTitle>
        {requestedApprovalLevel === undefined && !hideReasonNotes ? (
          <ApprovalReasonNotes pendingApproval={pendingApproval} />
        ) : null}
        {pendingApproval.primaryText ? (
          <ApprovalText primary>{pendingApproval.primaryText}</ApprovalText>
        ) : null}
        {requestedApprovalLevel !== undefined ? (
          <>
            {pendingApproval.prompt.trim() ? (
              <ApprovalText primary relaxed>
                {pendingApproval.prompt}
              </ApprovalText>
            ) : null}
            {!hideReasonNotes ? <ApprovalReasonNotes pendingApproval={pendingApproval} /> : null}
            <div className="flex items-start gap-1.5 text-xs leading-normal text-muted-foreground">
              <RequestedLevelIcon
                strokeWidth={1.75}
                className="mt-[3px] size-3 shrink-0"
                aria-hidden
              />
              <div className="min-w-0">{requestedLevelLabel}</div>
            </div>
          </>
        ) : pendingApproval.fileDiffPreviews?.length ? (
          // flex-col (not grid): a grid's implicit auto track sizes to the frame's max-content
          // and would blow past the card; the flex column follows the card width and lets the
          // frame's overflow-x-auto scroll long lines instead.
          <CardDescription className="flex min-w-0 flex-col gap-2 text-xs leading-normal">
            <LazyChunkErrorBoundary
              key={`diff:${approvalBoundaryKey}:${previewRetryEpoch}`}
              resetChunk={lazyFileDiffPreviewFrame.reset}
              onRetry={handleRetryPreviewChunk}
            >
              <Suspense fallback={null}>
                {pendingApproval.fileDiffPreviews.map((preview) => (
                  <LazyFileDiffPreviewFrame key={preview.relativePath} {...preview} />
                ))}
              </Suspense>
            </LazyChunkErrorBoundary>
          </CardDescription>
        ) : pendingApproval.fileContentPreview ? (
          <CardDescription className="flex min-w-0 flex-col gap-2 text-xs leading-normal">
            <LazyChunkErrorBoundary
              key={`content:${approvalBoundaryKey}:${previewRetryEpoch}`}
              resetChunk={
                pendingApproval.fileContentPreview.directory
                  ? lazyDirectoryListPreview.reset
                  : lazyFileContentPreviewFrame.reset
              }
              onRetry={handleRetryPreviewChunk}
            >
              <Suspense fallback={null}>
                {pendingApproval.fileContentPreview.directory ? (
                  <LazyDirectoryListPreview content={pendingApproval.fileContentPreview.content} />
                ) : (
                  <LazyFileContentPreviewFrame {...pendingApproval.fileContentPreview} />
                )}
              </Suspense>
            </LazyChunkErrorBoundary>
          </CardDescription>
        ) : shellCommand ? (
          <CardDescription className="text-xs leading-normal">
            <div className="max-h-[min(420px,50vh)] overflow-auto rounded-md border border-border/20 p-2">
              <ShellToolCommandHighlight command={shellCommand} />
            </div>
          </CardDescription>
        ) : toolCallArgumentsJson ? (
          <CardDescription className="text-xs leading-normal">
            <div className="max-h-[min(420px,50vh)] overflow-auto rounded-md border border-border/20 p-2">
              <JsonToolArgumentsHighlight argumentsJson={toolCallArgumentsJson} />
            </div>
          </CardDescription>
        ) : pendingApproval.prompt.trim() ? (
          <ApprovalText>{pendingApproval.prompt}</ApprovalText>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-2 px-3 pb-0 pt-0">
        <div className="grid gap-1.5">
          <Button
            size="sm"
            className="h-8 w-full justify-start px-2.5"
            onClick={() => onSubmitApproval({ kind: "allow" })}
            disabled={approveBusy}
          >
            <Check data-icon="inline-start" strokeWidth={1.75} />
            {t("app.allow")}
            <Kbd
              aria-label={t("composer.sendEnterKey")}
              className="ms-auto h-auto min-w-0 shrink-0 bg-transparent px-0 text-inherit"
            >
              <CornerDownLeft className="size-3" aria-hidden strokeWidth={1.75} />
            </Kbd>
          </Button>
          {!pendingApproval.oneTimeOnly && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 w-full justify-start px-2.5"
              onClick={() => onSubmitApproval({ kind: "allow", remember: "config" })}
              disabled={approveBusy || !pendingApproval.rememberTarget}
            >
              <ShieldCheck data-icon="inline-start" strokeWidth={1.75} />
              {t("app.alwaysAllow")}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-8 w-full justify-start px-2.5"
            onClick={() => onSubmitApproval({ kind: "deny" })}
            disabled={approveBusy}
          >
            <X data-icon="inline-start" strokeWidth={1.75} />
            {t("app.deny")}
          </Button>
        </div>
        {!pendingApproval.oneTimeOnly && (
          <div className={cn("flex min-h-8 items-stretch", DESKTOP_FORM_INPUT_SHELL)}>
            <Textarea
              value={approvalGuidance}
              onChange={(event) => onApprovalGuidanceChange(event.target.value)}
              onKeyDown={handleGuidanceKeyDown}
              disabled={approveBusy}
              aria-label={t("app.approvalGuidancePlaceholder")}
              placeholder={t("app.approvalGuidancePlaceholder")}
              className={DESKTOP_FORM_TEXTAREA_INNER}
            />
            {guidanceSendDisabled ? (
              guidanceSendButton
            ) : (
              <Tooltip delayDuration={300} disableHoverableContent>
                <TooltipTrigger asChild>{guidanceSendButton}</TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {() => (
                    // The shared tooltip host renders outside this card's provider subtree.
                    <ComposerLabelsProvider value={composerLabels}>
                      {t("app.send")} <ComposerSendEnterKbd />
                    </ComposerLabelsProvider>
                  )}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ApprovalReasonNotes({
  pendingApproval,
}: {
  pendingApproval: PendingToolApprovalSnapshot;
}) {
  if (!pendingApproval.hookMessage) {
    return null;
  }
  return (
    <div className="flex items-start gap-1.5 text-xs leading-normal text-muted-foreground">
      <CircleAlert strokeWidth={1.75} className="mt-[3px] size-3 shrink-0" aria-hidden />
      <div className="min-w-0 whitespace-pre-wrap">{pendingApproval.hookMessage}</div>
    </div>
  );
}
