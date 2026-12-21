import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { memo, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { cn } from "@spiritagent/ui/cn";

import { EXPLORER_ROW_LEADING_SPACER } from "./explorer-row";
import {
  EXPLORER_DIR_CHEVRON_CLASS,
  EXPLORER_ROW_ICON_CLASS,
  EXPLORER_ROW_TRIGGER_CLASS,
  explorerRowPaddingLeft,
} from "./helpers";
import type { CreatingEntryState } from "./types";

export type ExplorerCreateRowProps = {
  depth: number;
  kind: CreatingEntryState["kind"];
  value: string;
  error: string;
  onValueChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
};

export const ExplorerCreateRow = memo(function ExplorerCreateRow({
  depth,
  kind,
  value,
  error,
  onValueChange,
  onCommit,
  onCancel,
}: ExplorerCreateRowProps) {
  const { t } = useTranslation();
  const createErrorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const icon =
    kind === "dir" ? (
      <ChevronRight
        className={cn(EXPLORER_DIR_CHEVRON_CLASS, "rtl:rotate-180")}
        aria-hidden
        strokeWidth={1.75}
      />
    ) : (
      <WorkspaceFileIcon name="untitled.txt" className={EXPLORER_ROW_ICON_CLASS} />
    );

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) {
        return;
      }
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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
      onCommit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onCancel();
    }
  };

  const paddingInlineStart = `${explorerRowPaddingLeft(depth)}px`;
  const rowStyle = { paddingInlineStart };

  return (
    <div className="min-w-0">
      <div
        className={cn(EXPLORER_ROW_TRIGGER_CLASS, "before:bg-canvas-hover")}
        style={rowStyle}
        role="treeitem"
        aria-level={depth + 1}
      >
        {EXPLORER_ROW_LEADING_SPACER}
        {icon}
        <input
          ref={inputRef}
          type="text"
          className="min-w-0 flex-1 rounded border border-border/60 bg-background px-1 py-0 text-xs outline-none focus:border-ring"
          value={value}
          aria-label={kind === "dir" ? t("workspace.createFolder") : t("workspace.createFile")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? createErrorId : undefined}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onValueChange(event.target.value)}
          onBlur={() => {
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            onCommit();
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      {error ? (
        <p
          id={createErrorId}
          role="alert"
          className="py-0.5 ps-1 text-muted-foreground"
          style={{ paddingInlineStart }}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
});
