import { memo, useEffect, useEffectEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { mergeRecentIntoSuggestions } from "@spiritagent/api/workspace-file-reference-query";

import { WorkspaceFilePickerRow } from "@/components/workspace-file-picker-row";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@spiritagent/ui/command";
import {
  looksLikeAbsolutePath,
  normalizeAbsolutePathInput,
  toWorkspaceFileReferenceQueryInput,
} from "@spiritagent/ui/rendering/file-picker-path";
import { useCommandListWheelHover } from "@/hooks/use-command-list-wheel-hover";
import {
  DESKTOP_COMMAND_PALETTE_ITEM_CLASS,
  DESKTOP_COMMAND_PALETTE_ITEM_TONE,
} from "@/lib/desktop-chrome";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { cn } from "@spiritagent/ui/cn";

type WorkspaceFilePickerDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  indexReady: boolean;
  searchWorkspaceFiles(query: string): string[];
  /** Recent-pool file entries in display form (workspace-relative or absolute), MRU-first. */
  recentFiles: readonly string[];
  onOpenWorkspaceFile(relativePath: string): void;
  onOpenExternalFile(absolutePath: string): void;
  onValidateRecentFiles?: () => void;
  statHostTextFile(absolutePath: string): Promise<{ exists: boolean; isFile: boolean }>;
};

const WorkspaceFilePickerContent = memo(
  function WorkspaceFilePickerContent({
    open,
    onOpenChange,
    workspaceRoot,
    workspaceBinding,
    indexReady,
    searchWorkspaceFiles,
    recentFiles,
    onOpenWorkspaceFile,
    onOpenExternalFile,
    onValidateRecentFiles,
    statHostTextFile,
  }: WorkspaceFilePickerDialogProps) {
    const { t } = useTranslation();
    const [query, setQuery] = useState("");
    const [absolutePathResult, setAbsolutePathResult] = useState<{
      path: string | null;
      exists: boolean | null;
    }>({ path: null, exists: null });
    const commandListWheelHoverRef = useCommandListWheelHover();

    const validateRecentFiles = useEffectEvent(() => {
      onValidateRecentFiles?.();
    });

    useEffect(() => {
      if (open) {
        validateRecentFiles();
      }
    }, [open]);

    const workspaceSearchEnabled =
      workspaceBinding === "project" && workspaceRoot.trim().length > 0;

    const suggestions = useMemo(() => {
      const trimmed = query.trim();
      const indexSuggestions =
        workspaceSearchEnabled && indexReady
          ? searchWorkspaceFiles(toWorkspaceFileReferenceQueryInput(trimmed))
          : [];

      return mergeRecentIntoSuggestions(
        toWorkspaceFileReferenceQueryInput(trimmed),
        indexSuggestions,
        recentFiles,
      );
    }, [indexReady, query, recentFiles, searchWorkspaceFiles, workspaceSearchEnabled]);

    const trimmedQuery = query.trim();
    const absolutePathCandidate = looksLikeAbsolutePath(trimmedQuery)
      ? normalizeAbsolutePathInput(trimmedQuery)
      : null;
    const absolutePathExists =
      absolutePathResult.path === absolutePathCandidate ? absolutePathResult.exists : null;

    const runStatHostTextFile = useEffectEvent((candidatePath: string) =>
      statHostTextFile(candidatePath),
    );

    useEffect(() => {
      if (!open || !absolutePathCandidate) {
        return;
      }

      let cancelled = false;
      void runStatHostTextFile(absolutePathCandidate)
        .then((result) => {
          if (cancelled) {
            return;
          }
          setAbsolutePathResult({
            path: absolutePathCandidate,
            exists: result.exists && result.isFile,
          });
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          setAbsolutePathResult({ path: absolutePathCandidate, exists: false });
        });

      return () => {
        cancelled = true;
      };
    }, [absolutePathCandidate, open]);

    const closeAndOpenWorkspaceFile = (relativePath: string) => {
      onOpenChange(false);
      onOpenWorkspaceFile(relativePath);
    };

    const closeAndOpenExternalFile = (absolutePath: string) => {
      onOpenChange(false);
      onOpenExternalFile(absolutePath);
    };

    // Pool entries may display as absolute paths (out-of-workspace files); route them
    // to the external-open path, everything else stays a workspace-relative open.
    const closeAndOpenSuggestion = (path: string) => {
      if (looksLikeAbsolutePath(path)) {
        closeAndOpenExternalFile(path);
        return;
      }
      closeAndOpenWorkspaceFile(path);
    };

    const showEmpty =
      suggestions.length === 0 && (!absolutePathCandidate || absolutePathExists === false);
    const showAbsolutePathIcon = Boolean(absolutePathCandidate && absolutePathExists !== false);

    return (
      <Command shouldFilter={false} aria-label={t("workspace.filePickerTitle")}>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder={t("workspace.filePickerPlaceholder")}
        />
        <CommandList
          ref={commandListWheelHoverRef}
          className="max-h-[min(28rem,calc(100dvh-6rem))]"
        >
          {absolutePathCandidate && absolutePathExists !== false && showAbsolutePathIcon ? (
            <CommandItem
              key={`absolute:${absolutePathCandidate}`}
              value={`absolute:${absolutePathCandidate}`}
              className={DESKTOP_COMMAND_PALETTE_ITEM_CLASS}
              onSelect={() => closeAndOpenExternalFile(absolutePathCandidate)}
            >
              <WorkspaceFileIcon
                path={absolutePathCandidate}
                className={cn("text-popover-foreground", DESKTOP_COMMAND_PALETTE_ITEM_TONE)}
              />
              <span
                className={cn(
                  "min-w-0 truncate text-sm text-popover-foreground",
                  DESKTOP_COMMAND_PALETTE_ITEM_TONE,
                )}
              >
                {t("workspace.filePickerOpenAbsolutePath", { path: absolutePathCandidate })}
              </span>
            </CommandItem>
          ) : null}
          {suggestions.map((path) => (
            <CommandItem
              key={path}
              value={path}
              className={DESKTOP_COMMAND_PALETTE_ITEM_CLASS}
              onSelect={() => closeAndOpenSuggestion(path)}
            >
              <WorkspaceFilePickerRow path={path} />
            </CommandItem>
          ))}
          {showEmpty ? (
            <CommandEmpty>
              {workspaceSearchEnabled && !indexReady
                ? t("workspace.filePickerIndexing")
                : absolutePathCandidate && absolutePathExists === false
                  ? t("workspace.filePickerAbsolutePathNotFound")
                  : t("workspace.filePickerEmpty")}
            </CommandEmpty>
          ) : null}
        </CommandList>
      </Command>
    );
  },
  (_prev, next) => !next.open,
);

export const WorkspaceFilePickerDialog = memo(
  function WorkspaceFilePickerDialog(props: WorkspaceFilePickerDialogProps) {
    const { t } = useTranslation();
    const [openCycle, setOpenCycle] = useState(props.open ? 1 : 0);
    const [previousOpen, setPreviousOpen] = useState(props.open);
    if (previousOpen !== props.open) {
      setPreviousOpen(props.open);
      if (props.open) {
        setOpenCycle((cycle) => cycle + 1);
      }
    }

    return (
      <CommandDialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={t("workspace.filePickerTitle")}
        description={t("workspace.filePickerDescription")}
        className="sm:max-w-xl"
      >
        {openCycle > 0 ? <WorkspaceFilePickerContent key={openCycle} {...props} /> : null}
      </CommandDialog>
    );
  },
  (prev, next) => !prev.open && !next.open,
);
