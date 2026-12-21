import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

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
import { useCommandListWheelHover } from "@/hooks/use-command-list-wheel-hover";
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
import { DESKTOP_COMMAND_PALETTE_ITEM_CLASS } from "@/lib/desktop-chrome";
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

/**
 * Freeze rendered items while `open` transitions `true -> false` so Radix's exit animation
 * plays cleanly without recomputing palette items or flashing empty; Radix unmounts the
 * content once the exit transition ends, and a new `openCycle` key resets state on reopen.
 */
const ActionPickerContent = memo(
  function ActionPickerContent({
    open,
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
    const [commandValue, setCommandValue] = useState("");
    const localePreference = useSyncExternalStore(
      subscribeLocalePreference,
      getStoredLanguagePreference,
    );
    const commandListWheelHoverRef = useCommandListWheelHover();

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

    // cmdk keeps a stale value after view switches (old item id no longer in list),
    // and skips its internal select-first path while value is truthy. Re-bind to first item.
    if (open) {
      const visibleIds = new Set(items.map((item) => actionPaletteItemValue(item)));
      const first = items[0];
      const nextCommandValue = visibleIds.has(commandValue)
        ? commandValue
        : first
          ? actionPaletteItemValue(first)
          : "";
      if (nextCommandValue !== commandValue) {
        setCommandValue(nextCommandValue);
      }
    }

    const goBackToRoot = () => {
      setView("root");
      setQuery("");
    };

    const closeAndSelect = (item: ActionPaletteItem) => {
      if (isItemDisabled?.(item)) {
        return;
      }
      onOpenChange(false);
      onSelect(item);
    };

    const handleSelect = (item: ActionPaletteItem) => {
      if (isItemDisabled?.(item)) {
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
      closeAndSelect(item);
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

    const renderItem = (item: ActionPaletteItem) => {
      const disabled = isItemDisabled?.(item) ?? false;
      const selected =
        (isAppearanceOptionAction(item) && item.value === appearance) ||
        (isLocaleOptionAction(item) && item.value === localePreference);
      const showCheck = isAppearanceOptionAction(item) || isLocaleOptionAction(item);

      return (
        <CommandItem
          key={actionPaletteItemValue(item)}
          value={actionPaletteItemValue(item)}
          disabled={disabled}
          data-checked={selected ? true : undefined}
          className={cn(
            DESKTOP_COMMAND_PALETTE_ITEM_CLASS,
            disabled && "pointer-events-none opacity-50",
            showCheck && "[&>svg:last-child]:block",
            showCheck && !selected && "[&>svg:last-child]:opacity-0",
          )}
          onSelect={() => handleSelect(item)}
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
        </CommandItem>
      );
    };

    return (
      <Command
        shouldFilter={false}
        aria-label={t("actionPalette.title")}
        value={commandValue}
        onValueChange={setCommandValue}
      >
        <CommandInput
          value={query}
          onValueChange={setQuery}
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
        <CommandList
          ref={commandListWheelHoverRef}
          className="max-h-[min(28rem,calc(100dvh-6rem))]"
        >
          {view === "root"
            ? groupedRootItems.map(({ group, items: groupItems }) => (
                <CommandGroup key={group} heading={t(ACTION_PALETTE_GROUP_LABEL_KEYS[group])}>
                  {groupItems.map((item) => renderItem(item))}
                </CommandGroup>
              ))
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
        title={t("actionPalette.title")}
        description={t("actionPalette.description")}
        className="sm:max-w-xl"
        onEscapeKeyDown={(event) => {
          if (subviewBackRef.current?.()) {
            event.preventDefault();
          }
        }}
      >
        {openCycle > 0 ? (
          <ActionPickerContent key={openCycle} {...props} subviewBackRef={subviewBackRef} />
        ) : null}
      </CommandDialog>
    );
  },
  (prev, next) => !prev.open && !next.open,
);
