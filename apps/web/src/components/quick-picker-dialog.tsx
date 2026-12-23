import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Check } from "@spiritagent/icons/check";

import { toggleVariants } from "@spiritagent/ui/toggle";
import { looksLikeAbsolutePath } from "@spiritagent/ui/rendering/file-picker-path";
import { WorkspaceFilePickerRow } from "@/components/workspace-file-picker-row";
import { usePickerFiles, type PickerFileSource } from "@/hooks/use-picker-files";
import { ActionPickerRow } from "@/components/action-picker-row";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@spiritagent/ui/command";
import { useCommandList } from "@/hooks/use-command-list";
import { useAppearance } from "@/hooks/useAppearance";
import {
  ACTION_PICKER_GROUP_LABEL_KEYS,
  buildActionPickerItems,
  groupActionPickerRootItems,
  isLocaleOptionAction,
  isAppearanceOptionAction,
  type ActionPickerItem,
  type ActionPickerTaskItem,
  type ActionPickerView,
} from "@/lib/action-picker";
import {
  changeLanguage,
  getStoredLanguagePreference,
  isLanguagePreference,
  LOCALE_LABEL_KEYS,
  subscribeLanguagePreference,
} from "@/lib/i18n";
import { cn } from "@spiritagent/ui/cn";

const TABS = ["all", "actions", "files"] as const;
export type QuickPickerTab = (typeof TABS)[number];

type QuickPickerDialogProps = PickerFileSource & {
  tab: QuickPickerTab | null;
  onTabChange(tab: QuickPickerTab | null): void;
  onOpenWorkspaceFile(relativePath: string): void;
  onOpenExternalFile(absolutePath: string): void;
  onSelect(item: ActionPickerItem): void;
  onSavePatch(patch: { uiLocale: string }): Promise<boolean | void>;
  taskItems?: readonly ActionPickerTaskItem[];
  onRunTask?(taskKey: string): void;
  isItemDisabled?(item: ActionPickerItem): boolean;
  shouldIncludeItem?(item: ActionPickerItem): boolean;
};

const EMPTY_TASK_ITEMS: readonly ActionPickerTaskItem[] = [];

function subscribeLocalePreference(onStoreChange: () => void): () => void {
  return subscribeLanguagePreference(() => onStoreChange());
}

type PickerContentProps = QuickPickerDialogProps & {
  tab: QuickPickerTab;
  subviewBackRef: { current: (() => boolean) | null };
};

function PickerContent(props: PickerContentProps) {
  const {
    tab,
    onTabChange,
    onSelect,
    onSavePatch,
    taskItems = EMPTY_TASK_ITEMS,
    onRunTask,
    isItemDisabled,
    shouldIncludeItem,
    subviewBackRef,
  } = props;
  const { t } = useTranslation();
  const { appearance, setAppearance } = useAppearance();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rootQuery, setRootQuery] = useState("");
  const [subview, setSubview] = useState<{
    tab: QuickPickerTab;
    view: Exclude<ActionPickerView, "root">;
    query: string;
  } | null>(null);
  // Switching tabs keeps the main search, never the filter inside a submenu.
  if (subview && subview.tab !== tab) setSubview(null);
  const view = subview?.view ?? "root";
  const query = subview?.query ?? rootQuery;
  const all = tab === "all" && !subview;
  const preview = all && !query.trim();
  const { files, emptyMessage } = usePickerFiles(
    props,
    subview || tab === "actions" ? "off" : preview ? "recent" : "search",
    query,
  );
  const localePreference = useSyncExternalStore(
    subscribeLocalePreference,
    getStoredLanguagePreference,
  );

  const goBackToRoot = useCallback(() => {
    setSubview(null);
    inputRef.current?.focus();
  }, []);
  useLayoutEffect(() => {
    subviewBackRef.current = () => {
      if (view === "root") return false;
      goBackToRoot();
      return true;
    };
    return () => {
      subviewBackRef.current = null;
    };
  }, [subviewBackRef, view, goBackToRoot]);

  const items = useMemo(() => {
    if (tab === "files") return [];
    return buildActionPickerItems(query, t, view, taskItems).filter(
      (item) => (!preview || item.kind === "new-thread") && (shouldIncludeItem?.(item) ?? true),
    );
  }, [tab, preview, query, shouldIncludeItem, t, taskItems, view]);

  const labels = {
    all: t("quickPicker.all"),
    actions: t("common.actions"),
    files: t("workspace.files"),
  };
  const virtualItems = useMemo(() => {
    if (!all && tab !== "files" && view !== "tasks") return undefined;
    const actions = items.map((item, index) => ({
      value: item.id,
      label:
        item.kind === "task-option"
          ? item.label
          : "labelKey" in item
            ? t(item.labelKey)
            : item.name,
      disabled: isItemDisabled?.(item),
      detail: item.kind === "task-option" ? item.detail : undefined,
      item,
      heading: all && index === 0 ? labels.actions : undefined,
    }));
    if (!all) return tab === "files" ? files : actions;
    return [
      ...actions,
      ...files.map((file, index) => (index === 0 ? { ...file, heading: labels.files } : file)),
    ];
  }, [all, tab, view, items, files, isItemDisabled, t, labels.actions, labels.files]);
  const { commandProps, listRef, renderRows } = useCommandList(virtualItems);

  const previousTab = useRef(tab);
  useLayoutEffect(() => {
    if (previousTab.current === tab) return;
    previousTab.current = tab;
    // A result can belong to both tabs. Don't carry a deep highlight into a new scope.
    const first = items.find((item) => !isItemDisabled?.(item));
    commandProps.controller.setValue(first?.id ?? files[0]?.value ?? null);
    inputRef.current?.focus({ preventScroll: true });
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [tab, listRef, commandProps.controller, items, files, isItemDisabled]);

  // Keyboard navigation can activate a result outside the mounted window.
  const handleAction = (value: string) => {
    const file = files.find((entry) => entry.value === value);
    if (file) {
      onTabChange(null);
      if (file.absolute || looksLikeAbsolutePath(file.path)) props.onOpenExternalFile(file.path);
      else props.onOpenWorkspaceFile(file.path);
      return;
    }
    const item = items.find((entry) => entry.id === value);
    if (!item || isItemDisabled?.(item)) {
      return;
    }
    if (item.kind === "appearance-menu") {
      setSubview({ tab, view: "appearance", query: "" });
      return;
    }
    if (item.kind === "locale-menu") {
      setSubview({ tab, view: "locale", query: "" });
      return;
    }
    if (item.kind === "task-menu") {
      setSubview({ tab, view: "tasks", query: "" });
      return;
    }
    if (item.kind === "task-option") {
      onTabChange(null);
      onRunTask?.(item.taskKey);
      return;
    }
    if (isAppearanceOptionAction(item)) {
      setAppearance(item.value);
      return;
    }
    if (isLocaleOptionAction(item)) {
      const nextPreference = item.value;
      void changeLanguage(nextPreference).then((committed) => {
        if (committed) {
          void onSavePatch({ uiLocale: nextPreference });
        }
      });
      return;
    }
    onTabChange(null);
    onSelect(item);
  };

  const appearanceCurrentLabel = t(
    appearance === "system"
      ? "settings.appearanceSystem"
      : appearance === "light"
        ? "settings.appearanceLight"
        : "settings.appearanceDark",
  );
  const localeCurrentLabel = isLanguagePreference(localePreference)
    ? t(LOCALE_LABEL_KEYS[localePreference])
    : localePreference;

  const renderItem = (item: ActionPickerItem, index?: number) => {
    const disabled = isItemDisabled?.(item) ?? false;
    const selected =
      (isAppearanceOptionAction(item) && item.value === appearance) ||
      (isLocaleOptionAction(item) && item.value === localePreference);
    const showCheck = isAppearanceOptionAction(item) || isLocaleOptionAction(item);

    return (
      <CommandItem
        key={item.id}
        value={item.id}
        index={index}
        disabled={disabled}
        data-checked={selected ? true : undefined}
      >
        <ActionPickerRow
          item={item}
          currentValueLabel={
            item.kind === "appearance-menu"
              ? appearanceCurrentLabel
              : item.kind === "locale-menu"
                ? localeCurrentLabel
                : undefined
          }
        />
        {showCheck ? (
          <Check
            className={cn("ms-auto size-4 text-popover-foreground", !selected && "opacity-0")}
            aria-hidden
            strokeWidth={1.75}
          />
        ) : null}
      </CommandItem>
    );
  };

  const placeholder =
    subview || tab === "actions"
      ? t("actionPicker.placeholder")
      : tab === "files"
        ? t("workspace.filePickerPlaceholder")
        : t("common.search");
  const empty =
    subview || tab === "actions"
      ? t("actionPicker.empty")
      : (emptyMessage ?? (all ? t("quickPicker.empty") : t("workspace.filePickerEmpty")));

  return (
    <div
      className="flex min-h-0 min-w-0 flex-col"
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Tab" ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const offset = event.shiftKey ? -1 : 1;
        onTabChange(TABS[(TABS.indexOf(tab) + offset + TABS.length) % TABS.length]!);
      }}
    >
      <div role="tabpanel" id={id} aria-labelledby={id + tab} className="min-h-0 flex-1">
        <Command
          {...commandProps}
          filter={false}
          aria-label={labels[tab]}
          query={query}
          onQueryChange={(next) =>
            subview ? setSubview({ ...subview, query: next }) : setRootQuery(next)
          }
          onAction={handleAction}
          className="pb-1"
        >
          <CommandInput
            ref={inputRef}
            placeholder={placeholder}
            showBack={!!subview}
            onBack={goBackToRoot}
            backLabel={t("actionPicker.back")}
            onKeyDown={(event) => {
              if (
                subview &&
                event.key === "Backspace" &&
                !query &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                goBackToRoot();
              }
            }}
          />
          <CommandList ref={listRef} className="min-h-0 flex-1">
            {virtualItems
              ? renderRows((entry, index) =>
                  "item" in entry ? (
                    renderItem(entry.item, index)
                  ) : (
                    <CommandItem value={entry.value} label={entry.label} index={index}>
                      <WorkspaceFilePickerRow
                        path={entry.path}
                        openPathLabel={entry.absolute ? entry.label : undefined}
                      />
                    </CommandItem>
                  ),
                )
              : view === "root"
                ? groupActionPickerRootItems(items).map(({ group, items: groupItems }) => (
                    <CommandGroup key={group} heading={t(ACTION_PICKER_GROUP_LABEL_KEYS[group])}>
                      {groupItems.map((item) => renderItem(item))}
                    </CommandGroup>
                  ))
                : items.map((item) => renderItem(item))}
            {!items.length && !files.length ? <CommandEmpty>{empty}</CommandEmpty> : null}
          </CommandList>
        </Command>
      </div>
      <div
        role="tablist"
        aria-label={t("common.search")}
        className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-t border-border/60 px-1.5 no-scrollbar"
      >
        {TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={id + value}
            aria-controls={id}
            aria-selected={tab === value}
            data-pressed={tab === value || undefined}
            tabIndex={tab === value ? 0 : -1}
            className={cn(
              toggleVariants({ variant: "default", size: "sm" }),
              "shrink-0 text-muted-foreground hover:bg-overlay-hover data-pressed:bg-overlay-hover",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onTabChange(value);
              inputRef.current?.focus();
            }}
          >
            {labels[value]}
          </button>
        ))}
      </div>
    </div>
  );
}

export const QuickPickerDialog = memo(
  function QuickPickerDialog(props: QuickPickerDialogProps) {
    const { t } = useTranslation();
    const subviewBackRef = useRef<(() => boolean) | null>(null);
    const { tab } = props;
    return (
      <CommandDialog
        className="h-[min(32rem,calc(100dvh-2rem))] sm:max-w-[min(48rem,calc(100%-2rem))]"
        open={tab !== null}
        onOpenChange={(next, details) => {
          if (details.reason === "escape-key" && subviewBackRef.current?.()) {
            details.cancel();
            return;
          }
          if (!next) props.onTabChange(null);
        }}
        title={
          tab === "files"
            ? t("workspace.filePickerTitle")
            : tab === "actions"
              ? t("common.actions")
              : t("quickPicker.title")
        }
        description={
          tab === "files"
            ? t("workspace.filePickerDescription")
            : tab === "actions"
              ? t("actionPicker.description")
              : undefined
        }
      >
        {tab ? <PickerContent {...props} tab={tab} subviewBackRef={subviewBackRef} /> : null}
      </CommandDialog>
    );
  },
  (prev, next) => prev.tab === null && next.tab === null,
);
