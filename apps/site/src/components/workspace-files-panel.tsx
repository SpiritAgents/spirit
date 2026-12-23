import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { Folder } from "@spiritagent/icons/folder";
import { useCallback, useEffect, useRef, useState } from "react";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";

import { useI18n } from "@/i18n/provider";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";
import { workspaceExplorerIcon } from "@spiritagent/ui/rendering/workspace-explorer-icon";
import type { WorkspaceExplorerEntry, WorkspaceExplorerListResult } from "@/types/spirit-desktop";

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function fileBasename(path: string): string {
  const normalized = path.replace(/\\/gu, "/");
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) || path : path;
}

export function joinExplorerRel(parent: string, name: string): string {
  return parent === "" ? name : `${parent}/${name}`;
}

type DirCacheEntry =
  | { status: "loading" }
  | { status: "ready"; entries: WorkspaceExplorerEntry[] }
  | { status: "error"; message: string };

export type WorkspaceFilesPanelProps = {
  workspaceRoot: string;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
};

export function WorkspaceFilesPanel({
  workspaceRoot,
  listExplorerChildren,
}: WorkspaceFilesPanelProps) {
  const { messages } = useI18n();
  const [rootOpen, setRootOpen] = useState(true);
  const [cache, setCache] = useState<Record<string, DirCacheEntry>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const sourceGenerationRef = useRef(0);

  const loadDir = useCallback(
    async (relativePath: string, expectedGeneration: number, markLoading: boolean) => {
      if (markLoading) {
        setCache((current) => ({ ...current, [relativePath]: { status: "loading" } }));
      }
      try {
        const { entries } = await listExplorerChildren(relativePath);
        if (sourceGenerationRef.current !== expectedGeneration) {
          return;
        }
        setCache((current) => ({ ...current, [relativePath]: { status: "ready", entries } }));
      } catch (error) {
        if (sourceGenerationRef.current !== expectedGeneration) {
          return;
        }
        setCache((current) => ({
          ...current,
          [relativePath]: { status: "error", message: describeError(error) },
        }));
      }
    },
    [listExplorerChildren],
  );

  // The loader identity tracks the data source (and locale); stale directory listings must
  // not survive it.
  const [previousLoadSource, setPreviousLoadSource] = useState({
    workspaceRoot,
    listExplorerChildren,
  });
  if (
    previousLoadSource.workspaceRoot !== workspaceRoot ||
    previousLoadSource.listExplorerChildren !== listExplorerChildren
  ) {
    setPreviousLoadSource({ workspaceRoot, listExplorerChildren });
    setCache({});
    if (previousLoadSource.workspaceRoot !== workspaceRoot) {
      setExpanded({});
      setRootOpen(true);
    }
  }
  useEffect(() => {
    const generation = sourceGenerationRef.current + 1;
    sourceGenerationRef.current = generation;

    if (!workspaceRoot.trim()) {
      return () => {
        sourceGenerationRef.current += 1;
      };
    }

    let cancelled = false;
    void (async () => {
      try {
        const { entries } = await listExplorerChildren("");
        if (cancelled || sourceGenerationRef.current !== generation) {
          return;
        }
        setCache((current) => ({ ...current, "": { status: "ready", entries } }));
      } catch (error) {
        if (cancelled || sourceGenerationRef.current !== generation) {
          return;
        }
        setCache((current) => ({
          ...current,
          "": { status: "error", message: describeError(error) },
        }));
      }
    })();

    return () => {
      cancelled = true;
      sourceGenerationRef.current += 1;
    };
  }, [workspaceRoot, listExplorerChildren]);

  const onToggleDir = useCallback(
    (dirRel: string) => {
      const nextOpen = !expanded[dirRel];
      setExpanded((state) => ({ ...state, [dirRel]: nextOpen }));
      if (nextOpen) {
        const current = cache[dirRel];
        if (current === undefined || current.status === "error") {
          void loadDir(dirRel, sourceGenerationRef.current, true);
        }
      }
    },
    [cache, expanded, loadDir],
  );

  if (!workspaceRoot.trim()) {
    return <p className="text-muted-foreground">{messages.desktop.files.noWorkspace}</p>;
  }

  const rootLabel = fileBasename(workspaceRoot.trim()) || workspaceRoot.trim();

  const renderDirBody = (relativePath: string, depth: number) => {
    const state = cache[relativePath];
    if (!state || state.status === "loading") {
      return null;
    }
    if (state.status === "error") {
      return <p className="py-1 ps-1 text-destructive/90">{state.message}</p>;
    }
    return (
      <ul className="list-none p-0">
        {state.entries.map((entry) => {
          const childRel = joinExplorerRel(relativePath, entry.name);
          const isDir = entry.kind === "dir";
          const Icon = workspaceExplorerIcon(entry.name, entry.kind);
          const open = isDir && expanded[childRel] === true;

          if (!isDir) {
            return (
              <li key={childRel} className="min-w-0">
                <div
                  className="flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-[3px] text-start text-foreground/90"
                  style={{ paddingInlineStart: `${depth * 12 + 4}px` }}
                >
                  <span className="inline-block w-4 shrink-0" aria-hidden />
                  <Icon className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
                  <span dir="ltr" className="min-w-0 truncate text-muted-foreground">
                    {entry.name}
                  </span>
                </div>
              </li>
            );
          }

          return (
            <li key={childRel} className="min-w-0">
              <button
                type="button"
                className={cn(
                  DESKTOP_INSET_SURFACE,
                  "flex w-full min-w-0 items-center gap-1 rounded px-1 py-[3px] text-start",
                  "text-foreground/90 hover:before:bg-foreground/[0.06] dark:hover:before:bg-foreground/10",
                  "focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
                )}
                style={{ paddingInlineStart: `${depth * 12 + 4}px` }}
                aria-expanded={open}
                onClick={() => onToggleDir(childRel)}
              >
                {open ? (
                  <ChevronDown
                    className="size-3.5 shrink-0 opacity-60"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                ) : (
                  <ChevronRight
                    className="size-3.5 shrink-0 opacity-60 rtl:scale-x-[-1]"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                )}
                <Icon className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
                <span dir="ltr" className={`min-w-0 truncate ${FONT_WEIGHT_NORMAL}`}>
                  {entry.name}
                </span>
              </button>
              {open ? <div className="min-w-0">{renderDirBody(childRel, depth + 1)}</div> : null}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs">
      <button
        type="button"
        className={cn(
          DESKTOP_INSET_SURFACE,
          `mb-0.5 flex w-full min-w-0 shrink-0 items-center gap-1 rounded px-1 py-[5px] text-start ${FONT_WEIGHT_NORMAL}`,
          "text-foreground hover:before:bg-foreground/[0.06] dark:hover:before:bg-foreground/10",
          "focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
        )}
        aria-expanded={rootOpen}
        onClick={() => setRootOpen((open) => !open)}
      >
        {rootOpen ? (
          <ChevronDown className="size-3.5 shrink-0 opacity-60" aria-hidden strokeWidth={1.75} />
        ) : (
          <ChevronRight
            className="size-3.5 shrink-0 opacity-60 rtl:scale-x-[-1]"
            aria-hidden
            strokeWidth={1.75}
          />
        )}
        <Folder className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
        <span dir="ltr" className="min-w-0 truncate">
          {rootLabel}
        </span>
      </button>
      {rootOpen ? (
        <div
          className="spirit-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pe-0.5"
          role="tree"
          aria-label={messages.desktop.files.fileListAria}
          aria-busy={cache[""] === undefined || cache[""]?.status === "loading" ? true : undefined}
        >
          {renderDirBody("", 0)}
        </div>
      ) : null}
    </div>
  );
}
