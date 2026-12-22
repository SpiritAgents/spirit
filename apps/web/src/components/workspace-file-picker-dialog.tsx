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
import { useCommandDialogCycle, useCommandList } from "@/hooks/use-command-list";
import { DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND } from "@/lib/desktop-chrome";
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

    const showAbsolute = absolutePathExists !== false;
    const commands = useMemo(() => {
      const results = suggestions.map((path) => ({
        value: path,
        label: path,
        path,
        absolute: false,
      }));
      if (showAbsolute && absolutePathCandidate) {
        results.unshift({
          value: `absolute:${absolutePathCandidate}`,
          label: t("workspace.filePickerOpenAbsolutePath", { path: absolutePathCandidate }),
          path: absolutePathCandidate,
          absolute: true,
        });
      }
      return results;
    }, [absolutePathCandidate, showAbsolute, suggestions, t]);
    const { commandProps, listRef, renderRows } = useCommandList(commands);

    return (
      <Command
        {...commandProps}
        filter={false}
        query={query}
        onQueryChange={setQuery}
        aria-label={t("workspace.filePickerTitle")}
        onAction={(value) => {
          const command = commands.find((entry) => entry.value === value);
          if (!command) return;
          onOpenChange(false);
          // Recent files may refer to paths outside the workspace.
          if (command.absolute || looksLikeAbsolutePath(command.path))
            onOpenExternalFile(command.path);
          else onOpenWorkspaceFile(command.path);
        }}
      >
        <CommandInput placeholder={t("workspace.filePickerPlaceholder")} />
        <CommandList ref={listRef}>
          {renderRows(({ value, label, path, absolute }, index) => (
            <CommandItem value={value} label={label} index={index}>
              {absolute ? (
                <>
                  <WorkspaceFileIcon
                    path={path}
                    className={DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND}
                  />
                  <span className={cn("min-w-0 truncate", DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND)}>
                    {label}
                  </span>
                </>
              ) : (
                <WorkspaceFilePickerRow path={path} />
              )}
            </CommandItem>
          ))}
          {commands.length === 0 ? (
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
    const openCycle = useCommandDialogCycle(props.open);

    return (
      <CommandDialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={t("workspace.filePickerTitle")}
        description={t("workspace.filePickerDescription")}
      >
        {openCycle > 0 ? <WorkspaceFilePickerContent key={openCycle} {...props} /> : null}
      </CommandDialog>
    );
  },
  (prev, next) => !prev.open && !next.open,
);
