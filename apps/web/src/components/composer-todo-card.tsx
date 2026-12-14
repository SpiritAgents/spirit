import { Check } from "@spiritagent/icons/check";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Circle } from "lucide-react";

import type { ConversationTodoSnapshot } from "@spiritagent/api/types";
import {
  DESKTOP_COMPOSER_EDGE,
  DESKTOP_ELEVATION_SHADOW_SM,
  desktopComposerSurfaceBackdropClass,
  desktopFloatingComposerSurfaceBackdropClass,
} from "@/lib/desktop-translucency-surface";
import { readStorageItem, writeStorageItem } from "@/lib/safe-storage";
import { cn } from "@spiritagent/ui/cn";

type ComposerTodoCardProps = {
  todos: ConversationTodoSnapshot;
  sessionKey: string;
  useTranslucency?: boolean;
  surfaceAppearance?: "default" | "floating-frosted";
  /** Omit the bottom border when sitting flush on top of a frosted composer to avoid a double-alpha seam. */
  dockedFlush?: boolean;
};

/**
 * The bare todo rows (status icon + title, completed struck through) shared by the composer card
 * and the todo_write/todo_list tool detail: no header row, no chrome — the caller frames it.
 */
export function TodoItemsList({
  items,
  className,
}: {
  items: ReadonlyArray<{ title: string; status: "pending" | "in_progress" | "completed" }>;
  className?: string;
}) {
  return (
    <ul className={cn("space-y-0.5", className)}>
      {items.map((item, index) => (
        // Frozen per-render list (snapshot or post-write state): index keys never reorder.
        <li key={index} className="flex items-start gap-2 text-sm leading-snug">
          <StatusIcon
            status={
              item.status === "completed"
                ? "completed"
                : item.status === "in_progress"
                  ? "in-progress"
                  : "pending"
            }
          />
          <span
            className={cn(
              "min-w-0 flex-1",
              item.status === "completed" && "text-muted-foreground line-through",
            )}
          >
            {item.title}
          </span>
        </li>
      ))}
    </ul>
  );
}

function storageKey(sessionKey: string): string {
  return `spirit-todo-expanded:${sessionKey}`;
}

export function ComposerTodoCard({
  todos,
  sessionKey,
  useTranslucency = false,
  surfaceAppearance = "default",
  dockedFlush = false,
}: ComposerTodoCardProps) {
  const listId = useId();
  const expansionKey = `${sessionKey}\u0000${todos.items.length}`;
  const readExpanded = () => {
    const stored = readStorageItem(storageKey(sessionKey));
    if (stored === "0") {
      return false;
    }
    if (stored === "1") {
      return true;
    }
    return todos.items.length > 1;
  };
  const [expansion, setExpansion] = useState(() => ({
    key: expansionKey,
    expanded: readExpanded(),
  }));
  if (expansion.key !== expansionKey) {
    setExpansion({ key: expansionKey, expanded: readExpanded() });
  }
  const expanded = expansion.expanded;

  const firstActiveIndex = useMemo(
    () =>
      todos.items.findIndex((item) => item.status === "in_progress" || item.status === "pending"),
    [todos.items],
  );

  const completedCount = todos.items.filter((item) => item.status === "completed").length;
  const hasInProgress = todos.items.some((item) => item.status === "in_progress");

  const toggleExpanded = () => {
    setExpansion((current) => {
      const next = !current.expanded;
      writeStorageItem(storageKey(sessionKey), next ? "1" : "0");
      return { key: expansionKey, expanded: next };
    });
  };

  if (todos.items.length === 0) {
    return null;
  }

  const summaryTitle = todos.items[firstActiveIndex >= 0 ? firstActiveIndex : 0]?.title ?? "";

  return (
    <div
      data-spirit-surface="composer-todo-card"
      className={cn(
        "overflow-hidden rounded-t-2xl rounded-b-none transition-[max-height] duration-300 ease-out motion-reduce:transition-none",
        DESKTOP_COMPOSER_EDGE,
        dockedFlush && "border-b-0",
        DESKTOP_ELEVATION_SHADOW_SM,
        surfaceAppearance === "floating-frosted"
          ? desktopFloatingComposerSurfaceBackdropClass(useTranslucency)
          : desktopComposerSurfaceBackdropClass(useTranslucency),
      )}
    >
      <button
        type="button"
        onClick={toggleExpanded}
        className="flex w-full items-center gap-2 rounded-t-[inherit] px-3 py-2 text-start text-sm text-foreground outline-none hover:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        aria-expanded={expanded}
        aria-controls={listId}
      >
        <StatusIcon
          status={
            hasInProgress
              ? "in-progress"
              : todos.items.every((item) => item.status === "completed")
                ? "completed"
                : "pending"
          }
        />
        <span className="min-w-0 flex-1 truncate font-normal">{summaryTitle}</span>
        {!expanded && todos.items.length > 1 ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {completedCount}/{todos.items.length}
          </span>
        ) : null}
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-300 motion-reduce:transition-none",
            expanded ? "rotate-180" : "rotate-0",
          )}
          aria-hidden
          strokeWidth={1.75}
        />
      </button>
      <div
        id={listId}
        aria-hidden={!expanded}
        className={cn(
          "grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none",
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <TodoItemsList
            items={todos.items}
            className="max-h-56 overflow-y-auto overscroll-contain px-3 pt-0 pb-2.5"
          />
        </div>
      </div>
    </div>
  );
}

function StatusIcon({ status }: { status: "pending" | "in-progress" | "completed" }) {
  const { t } = useTranslation();
  const statusLabel =
    status === "completed"
      ? t("composer.todoStatus.completed")
      : status === "in-progress"
        ? t("composer.todoStatus.inProgress")
        : t("composer.todoStatus.pending");

  return (
    <>
      {status === "completed" ? (
        <Check
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
          strokeWidth={2.5}
        />
      ) : status === "in-progress" ? (
        <LoaderCircle
          className="mt-0.5 size-3.5 shrink-0 animate-spin text-foreground/80 motion-reduce:animate-none"
          aria-hidden
          strokeWidth={1.75}
        />
      ) : (
        <Circle
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/55"
          aria-hidden
          strokeWidth={1.5}
        />
      )}
      <span className="sr-only">{`${statusLabel} `}</span>
    </>
  );
}
