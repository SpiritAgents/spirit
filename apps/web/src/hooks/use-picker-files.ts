import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { mergeRecentIntoSuggestions } from "@spiritagent/api/workspace-file-reference-query";

import {
  looksLikeAbsolutePath,
  normalizeAbsolutePathInput,
  toWorkspaceFileReferenceQueryInput,
} from "@spiritagent/ui/rendering/file-picker-path";

/** A preview holds the first results of the list that search shows in full. */
export type PickerMode = "off" | "preview" | "search";
export const PICKER_PREVIEW_LIMIT = 3;

export type PickerFileSource = {
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  indexReady: boolean;
  searchWorkspaceFiles(query: string): string[];
  /** Recent-pool file entries in display form (workspace-relative or absolute), MRU-first. */
  recentFiles: readonly string[];
  onValidateRecentFiles?: () => void;
  statHostTextFile(absolutePath: string): Promise<{ exists: boolean; isFile: boolean }>;
};

export function usePickerFiles(source: PickerFileSource, mode: PickerMode, query: string) {
  const {
    workspaceRoot,
    workspaceBinding,
    indexReady,
    searchWorkspaceFiles,
    recentFiles,
    onValidateRecentFiles,
    statHostTextFile,
  } = source;
  const { t } = useTranslation();
  const enabled = mode !== "off";
  const [absolutePathResult, setAbsolutePathResult] = useState<{
    path: string | null;
    exists: boolean | null;
  }>({ path: null, exists: null });

  const validateRecentFiles = useEffectEvent(() => {
    onValidateRecentFiles?.();
  });

  useEffect(() => {
    if (enabled) validateRecentFiles();
  }, [enabled]);

  const workspaceSearchEnabled = workspaceBinding === "project" && workspaceRoot.trim().length > 0;

  const input = useMemo(
    () => (enabled ? toWorkspaceFileReferenceQueryInput(query) : ""),
    [enabled, query],
  );
  const canSearchIndex = enabled && workspaceSearchEnabled && indexReady;
  // Preview limits and revalidated recents only affect the merge.
  const matches = useMemo(
    () => (canSearchIndex ? searchWorkspaceFiles(input) : []),
    [canSearchIndex, input, searchWorkspaceFiles],
  );
  const suggestions = useMemo(() => {
    if (mode === "off") return [];
    return mergeRecentIntoSuggestions(input, matches, recentFiles, {
      limit: mode === "preview" ? PICKER_PREVIEW_LIMIT : undefined,
    });
  }, [input, matches, mode, recentFiles]);

  const trimmedQuery = query.trim();
  const absolutePathCandidate =
    mode === "search" && looksLikeAbsolutePath(trimmedQuery)
      ? normalizeAbsolutePathInput(trimmedQuery)
      : null;
  const absolutePathExists =
    absolutePathResult.path === absolutePathCandidate ? absolutePathResult.exists : null;

  const runStatHostTextFile = useEffectEvent((candidatePath: string) =>
    statHostTextFile(candidatePath),
  );

  useEffect(() => {
    if (!absolutePathCandidate) {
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
  }, [absolutePathCandidate]);

  const showAbsolute = absolutePathExists !== false;
  const files = useMemo(() => {
    const results = suggestions.map((path) => ({
      kind: "file" as const,
      value: `file:${path}`,
      label: path,
      path,
      absolute: false,
    }));
    if (showAbsolute && absolutePathCandidate) {
      results.unshift({
        kind: "file",
        value: `absolute:${absolutePathCandidate}`,
        label: t("workspace.filePickerOpenAbsolutePath", { path: absolutePathCandidate }),
        path: absolutePathCandidate,
        absolute: true,
      });
    }
    return results;
  }, [absolutePathCandidate, showAbsolute, suggestions, t]);
  const emptyMessage = !enabled
    ? null
    : workspaceSearchEnabled && !indexReady
      ? t("workspace.filePickerIndexing")
      : absolutePathCandidate && absolutePathExists === false
        ? t("workspace.filePickerAbsolutePathNotFound")
        : null;
  return { files, emptyMessage };
}
