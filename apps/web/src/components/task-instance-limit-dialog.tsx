import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@spiritagent/ui/dialog";
import { DESKTOP_OVERLAY_LIST_ITEM_SELECTED } from "@/lib/desktop-chrome";
import { formatCiDuration } from "@spiritagent/ui/rendering/format-ci-duration";
import {
  getTaskInstanceLimitPrompt,
  resolveTaskInstanceLimitPrompt,
  subscribeTaskInstanceLimitPrompt,
  type TaskInstanceLimitChoice,
  type TaskInstanceLimitPrompt,
  type TaskInstanceLimitPromptInstance,
} from "@/lib/task-run-service";
import { useElapsedDuration } from "@spiritagent/ui/rendering/use-elapsed-duration";
import { cn } from "@spiritagent/ui/cn";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";

/** Bridges the coordinator's synchronous instance-limit prompt into React state. */
export function TaskInstanceLimitDialog() {
  // Visibility and payload are decoupled so the content (label, instance list)
  // survives the close animation instead of blanking the moment the prompt
  // resolves — the same pattern as the sidebar delete dialog.
  const [prompt, setPrompt] = useState<TaskInstanceLimitPrompt | undefined>(() =>
    getTaskInstanceLimitPrompt(),
  );
  const [open, setOpen] = useState(() => prompt !== undefined);

  useEffect(
    () =>
      subscribeTaskInstanceLimitPrompt(() => {
        const next = getTaskInstanceLimitPrompt();
        if (next) {
          setPrompt(next);
          setOpen(true);
        } else {
          setOpen(false);
        }
      }),
    [],
  );

  const choose = (choice: TaskInstanceLimitChoice): void => {
    resolveTaskInstanceLimitPrompt(choice);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          choose({ kind: "cancel" });
        }
      }}
    >
      <DialogContent
        className="outline-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = event.currentTarget;
          if (content instanceof HTMLElement) {
            content.focus({ preventScroll: true });
          }
        }}
      >
        <TaskInstanceLimitDialogBody
          label={prompt?.task.label ?? ""}
          instances={prompt?.activeInstances ?? []}
          onChoose={choose}
        />
      </DialogContent>
    </Dialog>
  );
}

function TaskInstanceLimitDialogBody({
  label,
  instances,
  onChoose,
}: {
  label: string;
  instances: TaskInstanceLimitPromptInstance[];
  onChoose: (choice: TaskInstanceLimitChoice) => void;
}) {
  const { t } = useTranslation();
  // The first instance is always preselected: it reads as a list, and Replace is
  // immediately actionable.
  const [selected, setSelected] = useState<string | null>(() => instances[0]?.instanceKey ?? null);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("task.instanceLimitTitle", { label })}</DialogTitle>
        <DialogDescription>{t("task.instanceLimitDescription")}</DialogDescription>
      </DialogHeader>
      <RovingFocusGroup
        asChild
        orientation="vertical"
        defaultCurrentTabStopId={selected ?? undefined}
      >
        <div
          role="radiogroup"
          aria-label={t("task.instanceLimitTitle", { label })}
          className="max-h-48 overflow-y-auto overscroll-y-contain rounded-lg border border-outline-border"
        >
          {instances.map((entry) => (
            <TaskInstanceLimitRow
              key={entry.instanceKey}
              entry={entry}
              selected={selected === entry.instanceKey}
              onSelect={() => {
                setSelected(entry.instanceKey);
              }}
            />
          ))}
        </div>
      </RovingFocusGroup>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            onChoose({ kind: "cancel" });
          }}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          variant="default"
          size="sm"
          disabled={selected === null}
          onClick={() => {
            if (selected !== null) {
              onChoose({ kind: "replace", instanceKey: selected });
            }
          }}
        >
          {t("task.instanceLimitReplace")}
        </Button>
      </DialogFooter>
    </>
  );
}

function TaskInstanceLimitRow({
  entry,
  selected,
  onSelect,
}: {
  entry: TaskInstanceLimitPromptInstance;
  selected: boolean;
  onSelect: () => void;
}) {
  const elapsedMs = useElapsedDuration(entry.startedAt, true);
  return (
    <RovingFocusItem asChild tabStopId={entry.instanceKey} active={selected}>
      <div
        role="radio"
        aria-checked={selected}
        className={cn(
          "flex min-w-0 cursor-pointer items-center gap-2 px-3 py-3 outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
          // Same wash as the selected fill, so hovering a selected row changes nothing.
          "hover:bg-overlay-hover hover:text-accent-foreground",
          selected && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
        )}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.repeat ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229 ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
      >
        <span className="min-w-0 flex-1 truncate text-xs font-normal text-foreground/80">
          #{entry.instance}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/75 dark:text-muted-foreground/65">
          {formatCiDuration(Math.floor(elapsedMs / 1000))}
        </span>
      </div>
    </RovingFocusItem>
  );
}
