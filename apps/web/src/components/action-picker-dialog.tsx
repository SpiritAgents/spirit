import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "@spiritagent/icons/check";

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
import { useCommandDialogCycle, useCommandList } from "@/hooks/use-command-list";
import { useAppearance } from "@/hooks/useAppearance";
import {
  ACTION_PALETTE_GROUP_LABEL_KEYS,
  buildActionPaletteItemsWithTasks,
  groupActionPaletteRootItems,
  isLocaleOptionAction,
  isAppearanceOptionAction,
  type ActionPaletteItem,
  type ActionPaletteTaskItem,
  type ActionPaletteView,
} from "@/lib/action-palette";
import {
  changeLanguage,
  getStoredLanguagePreference,
  isLanguagePreference,
  LOCALE_LABEL_KEYS,
  subscribeLanguagePreference,
} from "@/lib/i18n";
import { cn } from "@spiritagent/ui/cn";

type ActionPickerDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(item: ActionPaletteItem): void;
  onSavePatch(patch: { uiLocale: string }): Promise<boolean | void>;
  taskItems?: readonly ActionPaletteTaskItem[];
  onRunTask?(taskKey: string): void;
  isItemDisabled?(item: ActionPaletteItem): boolean;
  shouldIncludeItem?(item: ActionPaletteItem): boolean;
};

const EMPTY_TASK_ITEMS: readonly ActionPaletteTaskItem[] = [];

function actionPaletteItemValue(item: ActionPaletteItem): string {
  return item.id;
}

function subscribeLocalePreference(onStoreChange: () => void): () => void {
  return subscribeLanguagePreference(() => onStoreChange());
}

type ActionPickerContentProps = ActionPickerDialogProps & {
  subviewBackRef: { current: (() => boolean) | null };
};

// Keep the current view intact through the exit animation. Each open cycle gets fresh state.
const ActionPickerContent = memo(
  function ActionPickerContent({
    onOpenChange,
    onSelect,
    onSavePatch,
    taskItems = EMPTY_TASK_ITEMS,
    onRunTask,
    isItemDisabled,
    shouldIncludeItem,
    subviewBackRef,
  }: ActionPickerContentProps) {
    const { t } = useTranslation();
    const { appearance, setAppearance } = useAppearance();
    const [query, setQuery] = useState("");
    const [view, setView] = useState<ActionPaletteView>("root");
    const localePreference = useSyncExternalStore(
      subscribeLocalePreference,
      getStoredLanguagePreference,
    );

    useLayoutEffect(() => {
      subviewBackRef.current = () => {
        if (view === "root") {
          return false;
        }
        setView("root");
        setQuery("");
        return true;
      };
      return () => {
        subviewBackRef.current = null;
      };
    }, [subviewBackRef, view]);

    const items = useMemo(
      () =>
        buildActionPaletteItemsWithTasks(query, t, view, taskItems).filter(
          (item) => shouldIncludeItem?.(item) ?? true,
        ),
      [query, shouldIncludeItem, t, taskItems, view],
    );

    const groupedRootItems = useMemo(
      () => (view === "root" ? groupActionPaletteRootItems(items) : []),
      [items, view],
    );

    const tasks = useMemo(
      () =>
        view === "tasks"
          ? items.flatMap((item) =>
              item.kind === "task-option"
                ? [
                    {
                      value: item.id,
                      label: item.label,
                      detail: item.detail,
                      disabled: isItemDisabled?.(item),
                      item,
                    },
                  ]
                : [],
            )
          : undefined,
      [items, view, isItemDisabled],
    );
    const { commandProps, listRef, renderRows } = useCommandList(tasks);

    const goBackToRoot = () => {
      setView("root");
      setQuery("");
    };

    // Virtual task rows may be unmounted when the keyboard runs a command.
    const handleAction = (value: string) => {
      const item = items.find((entry) => actionPaletteItemValue(entry) === value);
      if (!item || isItemDisabled?.(item)) {
        return;
      }
      if (item.kind === "appearance-menu") {
        setView("appearance");
        setQuery("");
        return;
      }
      if (item.kind === "locale-menu") {
        setView("locale");
        setQuery("");
        return;
      }
      if (item.kind === "task-menu") {
        setView("tasks");
        setQuery("");
        return;
      }
      if (item.kind === "task-option") {
        onOpenChange(false);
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
      onOpenChange(false);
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

    const renderItem = (item: ActionPaletteItem, index?: number) => {
      const disabled = isItemDisabled?.(item) ?? false;
      const selected =
        (isAppearanceOptionAction(item) && item.value === appearance) ||
        (isLocaleOptionAction(item) && item.value === localePreference);
      const showCheck = isAppearanceOptionAction(item) || isLocaleOptionAction(item);

      return (
        <CommandItem
          key={actionPaletteItemValue(item)}
          value={actionPaletteItemValue(item)}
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

    return (
      <Command
        {...commandProps}
        filter={false}
        aria-label={t("actionPalette.title")}
        query={query}
        onQueryChange={setQuery}
        onAction={handleAction}
      >
        <CommandInput
          placeholder={t("actionPalette.placeholder")}
          showBack={view !== "root"}
          onBack={goBackToRoot}
          backLabel={t("actionPalette.back")}
          onKeyDown={(event) => {
            if (view === "root") {
              return;
            }
            if (event.key !== "Backspace") {
              return;
            }
            if (query.length > 0) {
              return;
            }
            event.preventDefault();
            goBackToRoot();
          }}
        />
        <CommandList ref={listRef}>
          {view === "root"
            ? groupedRootItems.map(({ group, items: groupItems }) => (
                <CommandGroup key={group} heading={t(ACTION_PALETTE_GROUP_LABEL_KEYS[group])}>
                  {groupItems.map((item) => renderItem(item))}
                </CommandGroup>
              ))
            : tasks
              ? renderRows(({ item }, index) => renderItem(item, index))
              : items.map((item) => renderItem(item))}
          {items.length === 0 ? <CommandEmpty>{t("actionPalette.empty")}</CommandEmpty> : null}
        </CommandList>
      </Command>
    );
  },
  (_prev, next) => !next.open,
);

export const ActionPickerDialog = memo(
  function ActionPickerDialog(props: ActionPickerDialogProps) {
    const { t } = useTranslation();
    const subviewBackRef = useRef<(() => boolean) | null>(null);
    const openCycle = useCommandDialogCycle(props.open);

    return (
      <CommandDialog
        open={props.open}
        onOpenChange={(next, details) => {
          if (details.reason === "escape-key" && subviewBackRef.current?.()) {
            details.cancel();
            return;
          }
          props.onOpenChange(next);
        }}
        title={t("actionPalette.title")}
        description={t("actionPalette.description")}
      >
        {openCycle > 0 ? (
          <ActionPickerContent key={openCycle} {...props} subviewBackRef={subviewBackRef} />
        ) : null}
      </CommandDialog>
    );
  },
  (prev, next) => !prev.open && !next.open,
);
