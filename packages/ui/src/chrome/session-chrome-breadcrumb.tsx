import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "../breadcrumb.js";
import { cn } from "../cn.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";
import {
  DESKTOP_CHROME_ACTIVE_TEXT,
  DESKTOP_CHROME_MUTED_TEXT,
  DESKTOP_SESSION_TITLE_HOVER_CLASS,
  DESKTOP_SIDEBAR_TEXT_CLASS,
  SESSION_TITLE_RENAME_INPUT_CLASS,
} from "./chrome-tokens.js";

export type SessionChromeBreadcrumbProps = {
  sessionTitle: string;
  sessionTitleSuffix?: string | null;
  subagentPromptText?: string | null;
  onExitSubagentViewer?: () => void;
  renaming?: boolean;
  renameValue?: string;
  renameAriaLabel?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: () => void;
  /** Optional wrapper around the session title trigger (e.g. a rich Git tooltip in desktop). */
  wrapSessionTitle?: (node: ReactNode) => ReactNode;
  /** Show native title attributes when no custom tooltip wrapper is supplied. */
  showNativeTitle?: boolean;
  /** Render inside a `<nav aria-label="breadcrumb">` landmark. Set to `false` inside embedded site previews. */
  navigationLandmark?: boolean;
};

function sessionTitleButtonClass(interactive: boolean): string {
  return cn(
    "electron-no-drag min-w-0 w-full truncate rounded-sm p-0 text-start",
    DESKTOP_SIDEBAR_TEXT_CLASS,
    DESKTOP_CHROME_MUTED_TEXT,
    interactive &&
      cn(
        DESKTOP_SESSION_TITLE_HOVER_CLASS,
        "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
      ),
  );
}

export function SessionChromeBreadcrumb({
  sessionTitle,
  sessionTitleSuffix,
  subagentPromptText,
  onExitSubagentViewer,
  renaming = false,
  renameValue = "",
  renameAriaLabel = "Rename Thread",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
  wrapSessionTitle,
  showNativeTitle = false,
  navigationLandmark = true,
}: SessionChromeBreadcrumbProps) {
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const trimmedSessionTitle = sessionTitle.trim();
  const trimmedSessionTitleSuffix = sessionTitleSuffix?.trim() ?? "";
  const trimmedSubagentPromptText = subagentPromptText?.trim() ?? "";
  const titleInteractive = Boolean(onRenameStart);

  useLayoutEffect(() => {
    if (!renaming) {
      return;
    }
    skipBlurCommitRef.current = false;
    const input = renameInputRef.current;
    if (!input) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => cancelAnimationFrame(frameId);
  }, [renaming]);

  if (!trimmedSessionTitle && !renaming) {
    return null;
  }

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onRenameCommit?.();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onRenameCancel?.();
    }
  };

  const wrap = (node: ReactNode) => (wrapSessionTitle ? wrapSessionTitle(node) : node);
  const nativeTitle = showNativeTitle && !wrapSessionTitle ? trimmedSessionTitle : undefined;

  const sessionTitleContent = trimmedSessionTitleSuffix ? (
    <span className="inline-flex min-w-0 max-w-full items-baseline gap-1.5">
      <span className="min-w-0 truncate">{trimmedSessionTitle}</span>
      <span className="shrink-0 text-foreground-subtle">{trimmedSessionTitleSuffix}</span>
    </span>
  ) : (
    trimmedSessionTitle
  );

  const sessionTitleNode = renaming ? (
    <input
      ref={renameInputRef}
      dir="auto"
      value={renameValue}
      className={cn(SESSION_TITLE_RENAME_INPUT_CLASS, "electron-no-drag w-full")}
      aria-label={renameAriaLabel}
      onChange={(event) => onRenameValueChange?.(event.target.value)}
      onKeyDown={handleRenameKeyDown}
      onBlur={() => {
        if (!skipBlurCommitRef.current) {
          onRenameCommit?.();
        }
        skipBlurCommitRef.current = false;
      }}
    />
  ) : trimmedSubagentPromptText ? (
    wrap(
      <button
        type="button"
        className={sessionTitleButtonClass(true)}
        title={nativeTitle}
        onClick={onExitSubagentViewer}
      >
        {trimmedSessionTitle}
      </button>,
    )
  ) : titleInteractive ? (
    wrap(
      <button
        type="button"
        className={sessionTitleButtonClass(true)}
        title={nativeTitle}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (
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
          if (event.key === "Enter" || event.key === "F2") {
            event.preventDefault();
            onRenameStart?.();
          }
        }}
        onDoubleClick={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          event.stopPropagation();
          onRenameStart?.();
        }}
      >
        {sessionTitleContent}
      </button>,
    )
  ) : (
    wrap(
      <span className={cn("block", sessionTitleButtonClass(false))} title={nativeTitle}>
        {sessionTitleContent}
      </span>,
    )
  );

  const breadcrumbClassName = cn("min-w-0", renaming && !trimmedSubagentPromptText && "flex-1");
  const list = (
    <BreadcrumbList className={cn("flex-nowrap gap-1.5 sm:gap-2", DESKTOP_SIDEBAR_TEXT_CLASS)}>
      <BreadcrumbItem
        className={cn(
          "min-w-0",
          renaming && !trimmedSubagentPromptText
            ? "max-w-full flex-1"
            : trimmedSubagentPromptText
              ? "max-w-[min(12rem,30vw)] shrink"
              : "max-w-[min(20rem,40vw)]",
        )}
      >
        {sessionTitleNode}
      </BreadcrumbItem>
      {trimmedSubagentPromptText ? (
        <>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0 max-w-[min(20rem,40vw)] flex-1">
            <BreadcrumbPage
              className={cn("min-w-0 truncate", FONT_WEIGHT_NORMAL, DESKTOP_CHROME_ACTIVE_TEXT)}
              title={showNativeTitle ? trimmedSubagentPromptText : undefined}
            >
              {trimmedSubagentPromptText}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </>
      ) : null}
    </BreadcrumbList>
  );

  if (!navigationLandmark) {
    return (
      <div data-slot="breadcrumb" className={breadcrumbClassName}>
        {list}
      </div>
    );
  }

  return <Breadcrumb className={breadcrumbClassName}>{list}</Breadcrumb>;
}
