import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { FilePlus, FolderPlus } from "lucide-react";
import { useCallback, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { prefersReducedMotion } from "@/lib/reduce-motion";
import { cn } from "@spiritagent/ui/cn";

import { isElementRtl } from "@/lib/direction";
import { EXPLORER_DIR_CHEVRON_CLASS, EXPLORER_ROOT_CREATE_BUTTON_CLASS } from "./helpers";
import type { CreatingEntryState } from "./types";

export type ExplorerRootHeaderProps = {
  rootLabel: string;
  rootTarget: WorkspaceExplorerContextTarget;
  rootOpen: boolean;
  rootFocused: boolean;
  isElectron: boolean;
  treeCreateActionsVisible: boolean;
  rootTriggerRef: RefObject<HTMLButtonElement | null>;
  onRootClick: () => void;
  onSetRootOpen: (open: boolean) => void;
  onFocusFirstTreeItem: () => void;
  onCreateStart: (kind: CreatingEntryState["kind"]) => void;
};

export function ExplorerRootHeader({
  rootLabel,
  rootTarget,
  rootOpen,
  rootFocused,
  isElectron,
  treeCreateActionsVisible,
  rootTriggerRef,
  onRootClick,
  onSetRootOpen,
  onFocusFirstTreeItem,
  onCreateStart,
}: ExplorerRootHeaderProps) {
  const { t } = useTranslation();
  const [createTooltipAnchorLocked, setCreateTooltipAnchorLocked] = useState(false);
  const createTooltipOpenKindsRef = useRef<Set<"file" | "dir">>(new Set());

  const handleCreateTooltipOpenChange = useCallback((kind: "file" | "dir", open: boolean) => {
    if (open) {
      createTooltipOpenKindsRef.current.add(kind);
      setCreateTooltipAnchorLocked(true);
    } else if (prefersReducedMotion()) {
      createTooltipOpenKindsRef.current.delete(kind);
      if (createTooltipOpenKindsRef.current.size === 0) {
        setCreateTooltipAnchorLocked(false);
      }
    }
  }, []);

  const handleCreateTooltipAnimationEnd = useCallback(
    (kind: "file" | "dir", state: string | null) => {
      if (state !== "closed") {
        return;
      }
      createTooltipOpenKindsRef.current.delete(kind);
      if (createTooltipOpenKindsRef.current.size === 0) {
        setCreateTooltipAnchorLocked(false);
      }
    },
    [],
  );

  return (
    <div className="mb-0.5 shrink-0">
      <div
        className={cn(
          DESKTOP_INSET_SURFACE,
          "flex min-w-0 items-center rounded text-foreground/90",
          "hover:before:bg-canvas-hover",
          "has-[[data-explorer-root-trigger]:focus-visible]:before:ring-2 has-[[data-explorer-root-trigger]:focus-visible]:before:ring-inset has-[[data-explorer-root-trigger]:focus-visible]:before:ring-ring/50",
          rootFocused && "before:bg-canvas-hover",
        )}
      >
        <button
          ref={rootTriggerRef}
          type="button"
          data-explorer-root-trigger=""
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1 px-1 py-[3px] text-start outline-none focus-visible:ring-0",
            isElectron && "pe-11",
          )}
          aria-expanded={rootOpen}
          aria-current={rootFocused ? "true" : undefined}
          data-explorer-context-path={rootTarget.relativePath}
          data-explorer-context-kind={rootTarget.kind}
          data-explorer-context-name={rootTarget.name}
          onClick={onRootClick}
          onKeyDown={(event) => {
            const rtl = isElementRtl(event.currentTarget);
            const expandKey = rtl ? "ArrowLeft" : "ArrowRight";
            const collapseKey = rtl ? "ArrowRight" : "ArrowLeft";
            if (event.key === collapseKey && rootOpen) {
              event.preventDefault();
              onSetRootOpen(false);
            } else if (event.key === expandKey) {
              event.preventDefault();
              if (!rootOpen) {
                onSetRootOpen(true);
              } else {
                onFocusFirstTreeItem();
              }
            } else if (event.key === "ArrowDown" && rootOpen) {
              event.preventDefault();
              onFocusFirstTreeItem();
            }
          }}
        >
          {rootOpen ? (
            <ChevronDown className={EXPLORER_DIR_CHEVRON_CLASS} aria-hidden strokeWidth={1.75} />
          ) : (
            <ChevronRight
              className={cn(EXPLORER_DIR_CHEVRON_CLASS, "rtl:rotate-180")}
              aria-hidden
              strokeWidth={1.75}
            />
          )}
          <span dir="ltr" className="min-w-0 truncate">
            {rootLabel}
          </span>
        </button>
        {isElectron && (treeCreateActionsVisible || createTooltipAnchorLocked) ? (
          <div
            className={cn(
              "absolute inset-y-0 end-0.5 flex items-center gap-0",
              createTooltipAnchorLocked &&
                !treeCreateActionsVisible &&
                "pointer-events-none opacity-0",
            )}
          >
            <Tooltip
              delayDuration={300}
              disableHoverableContent
              onOpenChange={(open) => handleCreateTooltipOpenChange("file", open)}
            >
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className={EXPLORER_ROOT_CREATE_BUTTON_CLASS}
                  aria-label={t("workspace.createFile")}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCreateStart("file");
                  }}
                >
                  <FilePlus className="size-3" aria-hidden strokeWidth={1.75} />
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                sideOffset={4}
                onAnimationEnd={(event) => {
                  if (event.target !== event.currentTarget) {
                    return;
                  }
                  handleCreateTooltipAnimationEnd(
                    "file",
                    event.currentTarget.getAttribute("data-state"),
                  );
                }}
              >
                {t("workspace.createFile")}
              </TooltipContent>
            </Tooltip>
            <Tooltip
              delayDuration={300}
              disableHoverableContent
              onOpenChange={(open) => handleCreateTooltipOpenChange("dir", open)}
            >
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className={EXPLORER_ROOT_CREATE_BUTTON_CLASS}
                  aria-label={t("workspace.createFolder")}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCreateStart("dir");
                  }}
                >
                  <FolderPlus className="size-3" aria-hidden strokeWidth={1.75} />
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                sideOffset={4}
                onAnimationEnd={(event) => {
                  if (event.target !== event.currentTarget) {
                    return;
                  }
                  handleCreateTooltipAnimationEnd(
                    "dir",
                    event.currentTarget.getAttribute("data-state"),
                  );
                }}
              >
                {t("workspace.createFolder")}
              </TooltipContent>
            </Tooltip>
          </div>
        ) : null}
      </div>
    </div>
  );
}
