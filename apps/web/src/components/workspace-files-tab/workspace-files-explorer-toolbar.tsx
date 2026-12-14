import { Compose } from "@spiritagent/icons/compose";
import { Search } from "@spiritagent/icons/search";
import { Eye, ListTree, Play } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { Toggle } from "@spiritagent/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import {
  DESKTOP_FILES_EXPLORER_TOOLBAR_ICON_BTN,
  DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS,
} from "@/lib/desktop-chrome";
import { useWorkspaceToolsShellHorizontalDivider } from "@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider";
import { cn } from "@spiritagent/ui/cn";
import { FILES_EXPLORER_TOOLBAR_SHELL_DIVIDER_ATTR } from "@spiritagent/ui/rendering/workspace-tools-panel-edge";
import type { MarkdownViewMode } from "./types";

export type WorkspaceFilesExplorerToolbarProps = {
  fileTreeOpen: boolean;
  onToggleFileTree: () => void;
  fileSearchOpen: boolean;
  onToggleFileSearch: () => void;
  fileOpen: boolean;
  headerTitle: string;
  headerSubtitle: string;
  isMarkdownDocument: boolean;
  markdownViewMode: MarkdownViewMode;
  onToggleMarkdownViewMode: (value: string) => void;
  docReady: boolean;
  docReadOnly: boolean;
  showStartImplementing: boolean;
  startImplementingDisabled: boolean;
  onStartImplementing?: () => void;
};

export function WorkspaceFilesExplorerToolbar({
  fileTreeOpen,
  onToggleFileTree,
  fileSearchOpen,
  onToggleFileSearch,
  fileOpen,
  headerTitle,
  headerSubtitle,
  isMarkdownDocument,
  markdownViewMode,
  onToggleMarkdownViewMode,
  docReady,
  docReadOnly,
  showStartImplementing,
  startImplementingDisabled,
  onStartImplementing,
}: WorkspaceFilesExplorerToolbarProps) {
  const { t } = useTranslation();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const fileTreeTooltip = fileSearchOpen
    ? t("workspace.showFileTree")
    : fileTreeOpen
      ? t("workspace.hideFileTree")
      : t("workspace.showFileTree");
  const fileSearchTooltip = fileSearchOpen
    ? fileTreeOpen
      ? t("workspace.hideContentSearch")
      : t("workspace.showContentSearch")
    : t("workspace.fileSearch");

  useWorkspaceToolsShellHorizontalDivider(
    toolbarRef,
    {
      enabled: true,
      edge: "bottom",
      dividerAttr: FILES_EXPLORER_TOOLBAR_SHELL_DIVIDER_ATTR,
    },
    [fileTreeOpen, fileSearchOpen, fileOpen, headerTitle, isMarkdownDocument, markdownViewMode],
  );

  return (
    <div
      ref={toolbarRef}
      className={cn(
        "flex shrink-0 items-center gap-1 py-1.5 ps-1 pe-2",
        DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS,
        fileOpen && "justify-between",
      )}
      role="toolbar"
      aria-label={t("workspace.fileExplorerToolbar")}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_FILES_EXPLORER_TOOLBAR_ICON_BTN}
              onClick={onToggleFileTree}
              aria-label={fileTreeTooltip}
              aria-expanded={fileTreeOpen}
              aria-pressed={fileTreeOpen && !fileSearchOpen}
            >
              <ListTree className="size-3.5" aria-hidden strokeWidth={1.75} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {fileTreeTooltip}
          </TooltipContent>
        </Tooltip>
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={DESKTOP_FILES_EXPLORER_TOOLBAR_ICON_BTN}
              onClick={onToggleFileSearch}
              aria-label={fileSearchTooltip}
              aria-pressed={fileSearchOpen && fileTreeOpen}
            >
              <Search className="size-3.5" aria-hidden strokeWidth={1.75} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {fileSearchTooltip}
          </TooltipContent>
        </Tooltip>
        {fileOpen ? (
          <span
            className="min-w-0 truncate text-xs font-normal text-foreground/95"
            title={headerSubtitle || undefined}
          >
            {headerTitle}
          </span>
        ) : null}
      </div>
      {fileOpen ? (
        <div className="flex shrink-0 items-center gap-0.5">
          {isMarkdownDocument ? (
            <RovingFocusGroup
              asChild
              orientation="horizontal"
              loop
              defaultCurrentTabStopId={markdownViewMode}
            >
              <div
                className="flex items-center gap-1"
                role="radiogroup"
                aria-label={t("workspace.markdownViewMode")}
              >
                <RovingFocusItem
                  asChild
                  tabStopId="preview"
                  active={markdownViewMode === "preview"}
                  focusable={docReady}
                >
                  <Toggle
                    variant="default"
                    size="sm"
                    className="text-xs"
                    pressed={markdownViewMode === "preview"}
                    onPressedChange={(pressed) => {
                      if (pressed) {
                        onToggleMarkdownViewMode("preview");
                      }
                    }}
                    role="radio"
                    aria-checked={markdownViewMode === "preview"}
                    aria-pressed={undefined}
                    aria-label={t("workspace.markdownPreview")}
                    title={t("workspace.markdownPreview")}
                    disabled={!docReady}
                  >
                    <Eye className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("workspace.preview")}
                  </Toggle>
                </RovingFocusItem>
                <RovingFocusItem
                  asChild
                  tabStopId="edit"
                  active={markdownViewMode === "edit"}
                  focusable={docReady && !docReadOnly}
                >
                  <Toggle
                    variant="default"
                    size="sm"
                    className="text-xs"
                    pressed={markdownViewMode === "edit"}
                    onPressedChange={(pressed) => {
                      if (pressed) {
                        onToggleMarkdownViewMode("edit");
                      }
                    }}
                    role="radio"
                    aria-checked={markdownViewMode === "edit"}
                    aria-pressed={undefined}
                    aria-label={t("workspace.markdownEdit")}
                    title={
                      docReadOnly ? t("workspace.currentDocReadOnly") : t("workspace.markdownEdit")
                    }
                    disabled={!docReady || docReadOnly}
                  >
                    <Compose className="size-3.5" aria-hidden strokeWidth={1.75} />
                    {t("workspace.edit")}
                  </Toggle>
                </RovingFocusItem>
              </div>
            </RovingFocusGroup>
          ) : null}
          {showStartImplementing ? (
            <button
              type="button"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none enabled:hover:bg-canvas-hover enabled:hover:text-chrome-emphasis focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
              disabled={startImplementingDisabled}
              aria-label={t("workspace.startImplementing")}
              title={t("workspace.startImplementing")}
              onClick={onStartImplementing}
            >
              <Play className="size-3.5" aria-hidden strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
