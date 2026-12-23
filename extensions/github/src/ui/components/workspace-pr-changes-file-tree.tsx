import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { Folder } from "@spiritagent/icons/folder";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";

import { cn } from "@spiritagent/ui/cn";
import type { PrChangedFilesTreeNode } from "../lib/pr-changed-files-tree.js";

const TREE_ROW_SURFACE_CLASS = cn(
  DESKTOP_INSET_SURFACE,
  "flex w-full min-w-0 cursor-pointer items-center rounded px-1 py-[3px] text-start text-xs outline-none",
  "text-foreground/90 hover:before:bg-canvas-hover",
  "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

export type WorkspacePrChangesFileTreeProps = {
  nodes: PrChangedFilesTreeNode[];
  onSelectFile: (filename: string) => void;
  className?: string;
};

const PrChangesTreeNodeRow = memo(function PrChangesTreeNodeRow({
  node,
  depth,
  onSelectFile,
}: {
  node: PrChangedFilesTreeNode;
  depth: number;
  onSelectFile: (filename: string) => void;
}) {
  const [open, setOpen] = useState(depth < 2);

  if (node.kind === "file") {
    return (
      <li role="treeitem" className="min-w-0">
        <button
          type="button"
          className={cn(TREE_ROW_SURFACE_CLASS, "gap-1.5")}
          style={{ paddingInlineStart: depth * 12 + 4 }}
          onClick={() => onSelectFile(node.path)}
        >
          <span className="inline-block w-4 shrink-0" aria-hidden />
          <WorkspaceFileIcon path={node.path} />
          <span className="min-w-0 truncate">
            <bdi dir="ltr">{node.name}</bdi>
          </span>
        </button>
      </li>
    );
  }

  return (
    <li role="treeitem" aria-expanded={open} className="min-w-0">
      <button
        type="button"
        className={cn(TREE_ROW_SURFACE_CLASS, "gap-1")}
        style={{ paddingInlineStart: depth * 12 + 4 }}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0 opacity-60" aria-hidden strokeWidth={1.75} />
        ) : (
          <ChevronRight
            className="size-3.5 shrink-0 opacity-60 rtl:scale-x-[-1]"
            aria-hidden
            strokeWidth={1.75}
          />
        )}
        <Folder className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
        <span className="min-w-0 truncate">
          <bdi dir="ltr">{node.name}</bdi>
        </span>
      </button>
      {open ? (
        <ul role="group" className="list-none p-0">
          {node.children.map((child) => (
            <PrChangesTreeNodeRow
              key={child.kind === "dir" ? `dir:${child.path}` : `file:${child.path}`}
              node={child}
              depth={depth + 1}
              onSelectFile={onSelectFile}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
});

export const WorkspacePrChangesFileTree = memo(function WorkspacePrChangesFileTree({
  nodes,
  onSelectFile,
  className,
}: WorkspacePrChangesFileTreeProps) {
  const { t } = useTranslation();

  return (
    <ul
      role="tree"
      aria-label={t("workspace.prChangesFileTreeAria")}
      className={cn("list-none p-0 py-[3px] text-xs", className)}
    >
      {nodes.map((node) => (
        <PrChangesTreeNodeRow
          key={node.kind === "dir" ? `dir:${node.path}` : `file:${node.path}`}
          node={node}
          depth={0}
          onSelectFile={onSelectFile}
        />
      ))}
    </ul>
  );
});
