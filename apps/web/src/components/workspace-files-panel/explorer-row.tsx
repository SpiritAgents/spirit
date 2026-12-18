import {
  useId,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { cn } from "@spiritagent/ui/cn";

import { isElementRtl } from "@/lib/direction";
import { EXPLORER_ROW_TRIGGER_CLASS, explorerRowPaddingLeft, focusRenameInput } from "./helpers";

export const EXPLORER_ROW_LEADING_SPACER = (
  <span className="inline-block w-4 shrink-0" aria-hidden />
);

export type ExplorerRowProps = {
  target: WorkspaceExplorerContextTarget;
  depth: number;
  expanded?: boolean;
  selected: boolean;
  renaming: boolean;
  renameValue: string;
  renameError: string;
  onRenameValueChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onClick: () => void;
  leading: ReactNode;
  icon: ReactNode;
  dropHighlight?: boolean;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onDragOver?: (event: DragEvent<HTMLElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLElement>) => void;
  onDrop?: (event: DragEvent<HTMLElement>) => void;
  onFocusRoot: () => void;
  children?: ReactNode;
  ignored?: boolean;
  /** Display name when merging directory chains; defaults to `target.name`. */
  label?: string;
};

export function ExplorerRow({
  target,
  depth,
  expanded,
  selected,
  renaming,
  renameValue,
  renameError,
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onClick,
  leading,
  icon,
  dropHighlight = false,
  draggable = false,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onFocusRoot,
  children,
  ignored = false,
  label,
}: ExplorerRowProps) {
  const { t } = useTranslation();
  const renameErrorId = useId();
  const rowLabel = label ?? target.name;
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);

  useLayoutEffect(() => {
    if (!renaming) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) {
        return;
      }
      focusRenameInput(input, target.name);
    });
    return () => cancelAnimationFrame(frame);
  }, [renaming, target.name]);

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
      onRenameCommit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onRenameCancel();
    }
  };

  const handleTreeItemKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rtl = isElementRtl(event.currentTarget);
    const expandKey = rtl ? "ArrowLeft" : "ArrowRight";
    const collapseKey = rtl ? "ArrowRight" : "ArrowLeft";
    if (target.kind === "dir") {
      if (event.key === expandKey && !expanded) {
        onClick();
        return;
      }
      if (event.key === collapseKey && expanded) {
        onClick();
        return;
      }
      if (event.key === expandKey && expanded) {
        const listItem = event.currentTarget.closest("li");
        const firstChild = Array.from(
          listItem?.querySelectorAll<HTMLElement>("[data-roving-focus-item]") ?? [],
        ).find((element) => element !== event.currentTarget);
        firstChild?.focus();
        return;
      }
    }
    if (event.key === collapseKey) {
      const listItem = event.currentTarget.closest("li");
      const parentListItem = listItem?.parentElement?.closest("li");
      const parentTrigger = Array.from(parentListItem?.children ?? []).find((child) =>
        child.hasAttribute("data-roving-focus-item"),
      );
      if (parentTrigger instanceof HTMLElement) {
        parentTrigger.focus();
      } else {
        onFocusRoot();
      }
    }
  };

  const rowClassName = cn(
    EXPLORER_ROW_TRIGGER_CLASS,
    selected && "before:bg-canvas-hover",
    dropHighlight && "before:bg-primary/15",
  );
  const labelClassName = cn("min-w-0 truncate", ignored && "text-foreground/60");
  const paddingInlineStart = `${explorerRowPaddingLeft(depth)}px`;
  const rowStyle = { paddingInlineStart };

  const renameInput = (
    <input
      ref={renameInputRef}
      type="text"
      className="min-w-0 flex-1 rounded border border-border/60 bg-background px-1 py-0 text-xs outline-none focus:border-ring"
      value={renameValue}
      aria-label={t("workspace.rename")}
      aria-invalid={renameError ? true : undefined}
      aria-describedby={renameError ? renameErrorId : undefined}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onRenameValueChange(event.target.value)}
      onBlur={() => {
        if (skipBlurCommitRef.current) {
          skipBlurCommitRef.current = false;
          return;
        }
        onRenameCommit();
      }}
      onKeyDown={handleRenameKeyDown}
    />
  );

  const rowTrigger = renaming ? (
    <div
      className={rowClassName}
      style={rowStyle}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={target.kind === "dir" ? expanded : undefined}
    >
      {leading}
      {icon}
      {renameInput}
    </div>
  ) : (
    <RovingFocusItem asChild tabStopId={`entry:${target.relativePath}`} active={selected}>
      <button
        type="button"
        role="treeitem"
        draggable={draggable || undefined}
        className={rowClassName}
        style={rowStyle}
        aria-selected={selected}
        aria-expanded={target.kind === "dir" ? expanded : undefined}
        data-explorer-context-path={target.relativePath}
        data-explorer-context-kind={target.kind}
        data-explorer-context-name={target.name}
        {...(onDragOver ? { "data-explorer-folder-drop": target.relativePath } : {})}
        onClick={onClick}
        onKeyDown={handleTreeItemKeyDown}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {leading}
        {icon}
        <span className={labelClassName}>{rowLabel}</span>
      </button>
    </RovingFocusItem>
  );

  return (
    <li className="min-w-0">
      {rowTrigger}
      {renaming && renameError ? (
        <p
          id={renameErrorId}
          role="alert"
          className="py-0.5 ps-1 text-muted-foreground"
          style={{ paddingInlineStart }}
        >
          {renameError}
        </p>
      ) : null}
      {children}
    </li>
  );
}
