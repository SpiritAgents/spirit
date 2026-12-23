import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { MessageCircle } from "lucide-react";

import type {
  DesktopExtensionSearchItem,
  DesktopExtensionSearchQueryRequest,
  DesktopExtensionSearchResult,
  DesktopExtensionSearchRunRequest,
  InvokeExtensionActionRequest,
} from "@spiritagent/api/types";
import { Spinner } from "@spiritagent/ui/spinner";
import { toggleVariants } from "@spiritagent/ui/toggle";
import { looksLikeAbsolutePath } from "@spiritagent/ui/rendering/file-picker-path";
import { WorkspaceFilePickerRow } from "@/components/workspace-file-picker-row";
import { usePickerActions, type PickerActionSource } from "@/hooks/use-picker-actions";
import { usePickerExtensions } from "@/hooks/use-picker-extensions";
import { usePickerFiles, type PickerFileSource } from "@/hooks/use-picker-files";
import { usePickerSettings } from "@/hooks/use-picker-settings";
import { usePickerThreads, type PickerThreadSource } from "@/hooks/use-picker-threads";
import { ActionPickerRow } from "@/components/action-picker-row";
import { ExtensionTabIcon } from "@/components/extension-tab-icon";
import { QUICK_PICKER_ICON_CLASS, QuickPickerRow } from "@/components/quick-picker-row";
import type { SettingsItemSource } from "@/components/settings/settings-items";
import type { SettingsSearchTarget } from "@/components/settings/settings-search";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@spiritagent/ui/command";
import { useCommandList } from "@/hooks/use-command-list";
import { useAppearance } from "@/hooks/useAppearance";
import {
  isLocaleOptionAction,
  isAppearanceOptionAction,
  type ActionPickerItem,
  type ActionPickerView,
} from "@/lib/action-picker";
import { listExtensionSearchSources, type ExtensionSearchSource } from "@/lib/extension-search";
import { flattenPickerSections, sortPickerSections, type PickerEntry } from "@/lib/picker-entries";
import {
  changeLanguage,
  getStoredLanguagePreference,
  isLanguagePreference,
  LOCALE_LABEL_KEYS,
  subscribeLanguagePreference,
} from "@/lib/i18n";
import { cn } from "@spiritagent/ui/cn";

/** Search sources carry no order of their own: tabs and groups sort by the localized label. */
const SOURCES = {
  actions: {
    label: "common.actions",
    title: "common.actions",
    description: "actionPicker.description",
    placeholder: "actionPicker.placeholder",
    empty: "actionPicker.empty",
  },
  files: {
    label: "workspace.files",
    title: "workspace.filePickerTitle",
    description: "workspace.filePickerDescription",
    placeholder: "workspace.filePickerPlaceholder",
    empty: "workspace.filePickerEmpty",
  },
  settings: {
    label: "settings.title",
    title: "settings.title",
    description: "settingsPicker.description",
    placeholder: "settingsPicker.placeholder",
    empty: "settingsPicker.empty",
  },
  threads: {
    label: "common.threads",
    title: "common.threads",
    description: "threadPicker.description",
    placeholder: "threadPicker.placeholder",
    empty: "threadPicker.empty",
  },
} as const;
type BuiltInSource = keyof typeof SOURCES;
const SOURCE_IDS = Object.keys(SOURCES) as BuiltInSource[];
type QuickPickerSource = BuiltInSource | ExtensionSearchSource["id"];
export type QuickPickerTab = "all" | QuickPickerSource;

function isBuiltInSource(source: string): source is BuiltInSource {
  return Object.hasOwn(SOURCES, source);
}

type QuickPickerDialogProps = PickerActionSource &
  PickerFileSource &
  PickerThreadSource &
  SettingsItemSource & {
    tab: QuickPickerTab | null;
    onTabChange(tab: QuickPickerTab | null): void;
    onOpenThread(sessionId: string): void;
    onOpenSetting(target: SettingsSearchTarget): void;
    onOpenWorkspaceFile(relativePath: string): void;
    onOpenExternalFile(absolutePath: string): void;
    onSelect(item: ActionPickerItem): void;
    onSavePatch(patch: { uiLocale: string }): Promise<boolean | void>;
    onRunTask?(taskKey: string): void;
    onQueryExtension(
      request: DesktopExtensionSearchQueryRequest,
    ): Promise<DesktopExtensionSearchResult | null>;
    onRunExtensionItem(request: DesktopExtensionSearchRunRequest): Promise<void>;
    onInvokeExtensionAction(request: InvokeExtensionActionRequest): Promise<unknown>;
  };

const EMPTY_PATH: string[] = [];

function subscribeLocalePreference(onStoreChange: () => void): () => void {
  return subscribeLanguagePreference(() => onStoreChange());
}

/** A submenu of a built-in source or an extension. */
type PickerMenu = {
  tab: QuickPickerTab;
  source: QuickPickerSource;
  path: string[];
  placeholder?: string;
  query: string;
};

type PickerContentProps = QuickPickerDialogProps & {
  tab: QuickPickerTab;
  extensions: readonly ExtensionSearchSource[];
  menuBackRef: { current: (() => boolean) | null };
};

function PickerContent(props: PickerContentProps) {
  const { tab, onTabChange, onSelect, onSavePatch, onRunTask, extensions, menuBackRef } = props;
  const { t, i18n } = useTranslation();
  const { appearance, setAppearance } = useAppearance();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rootQuery, setRootQuery] = useState("");
  const [menus, setMenus] = useState<PickerMenu[]>([]);
  // Switching tabs keeps the main search, never the filter inside a submenu.
  if (menus.length && menus[0]!.tab !== tab) setMenus([]);
  const menu = menus.at(-1);
  const query = menu?.query ?? rootQuery;
  // A submenu belongs to one source. Without a single source, All combines every one of them.
  const source = menu ? menu.source : tab === "all" ? null : tab;
  const preview = !source && !query.trim();
  const modeOf = (id: BuiltInSource) =>
    source && source !== id ? "off" : preview ? "preview" : "search";
  const { files, emptyMessage } = usePickerFiles(props, modeOf("files"), query);
  const threads = usePickerThreads(props, modeOf("threads"), query);
  const settings = usePickerSettings(props, modeOf("settings"), query);
  const actions = usePickerActions(
    props,
    modeOf("actions"),
    query,
    source === "actions" && menu ? (menu.path[0] as ActionPickerView) : "root",
    source ? undefined : t(SOURCES.actions.label),
  );
  const contributions = usePickerExtensions({
    extensions,
    source,
    path: menu?.path ?? EMPTY_PATH,
    query,
    workspaceRoot: props.workspaceRoot,
    onQuery: props.onQueryExtension,
  });
  const { owner, loadMore, sections: contributed } = contributions;
  const localePreference = useSyncExternalStore(
    subscribeLocalePreference,
    getStoredLanguagePreference,
  );

  const goBack = useCallback(() => {
    setMenus((current) => current.slice(0, -1));
    inputRef.current?.focus();
  }, []);
  const openMenu = (next: Pick<PickerMenu, "source" | "path" | "placeholder">) =>
    setMenus((current) => [...current, { ...next, tab, query: "" }]);
  useLayoutEffect(() => {
    menuBackRef.current = () => {
      if (!menu) return false;
      goBack();
      return true;
    };
    return () => {
      menuBackRef.current = null;
    };
  }, [menuBackRef, menu, goBack]);

  const tabs: { id: QuickPickerTab; label: string }[] = [
    { id: "all", label: t("quickPicker.all") },
    ...sortPickerSections(
      [
        ...SOURCE_IDS.map((id) => ({ id, label: t(SOURCES[id].label) })),
        ...extensions
          .filter(({ search }) => !search.tab)
          .map(({ id, search }) => ({ id, label: search.name })),
      ],
      i18n.language,
    ),
  ];

  const entries = useMemo(() => {
    if (source) {
      return flattenPickerSections([
        ...actions,
        { entries: [...files, ...settings, ...threads] },
        // An extension decides the order of its own tab.
        ...(isBuiltInSource(source) ? sortPickerSections(contributed, i18n.language) : contributed),
      ]);
    }
    return flattenPickerSections(
      sortPickerSections(
        [
          ...actions,
          { label: t(SOURCES.files.label), entries: files },
          { label: t(SOURCES.settings.label), entries: settings },
          { label: t(SOURCES.threads.label), entries: threads },
          ...contributed,
        ],
        i18n.language,
      ),
    );
  }, [source, actions, files, settings, threads, contributed, i18n.language, t]);
  const { commandProps, listRef, renderRows, atEnd } = useCommandList(entries);

  useEffect(() => {
    if (atEnd) loadMore?.();
  });

  const place = JSON.stringify([tab, menu?.source, menu?.path]);
  const previousPlace = useRef(place);
  useLayoutEffect(() => {
    if (previousPlace.current === place) return;
    previousPlace.current = place;
    // A result can belong to both tabs. Don't carry a deep highlight into a new scope.
    commandProps.controller.setValue(entries.find((entry) => !entry.disabled)?.value ?? null);
    inputRef.current?.focus({ preventScroll: true });
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [place, listRef, commandProps.controller, entries]);

  const runAction = (item: ActionPickerItem) => {
    if ("view" in item) {
      openMenu({ source: "actions", path: [item.view] });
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
    if (item.kind === "task-option") onRunTask?.(item.taskKey);
    else onSelect(item);
  };

  const runExtensionItem = (
    contributor: ExtensionSearchSource,
    item: DesktopExtensionSearchItem,
  ) => {
    const path = menu?.path ?? [];
    if (item.submenu) {
      openMenu({ source: contributor.id, path: [...path, item.id], ...item.submenu });
      return;
    }
    const run = () =>
      props.onRunExtensionItem({
        extensionId: contributor.extension.id,
        contributionId: contributor.search.id,
        id: item.id,
        path,
      });
    if (item.checked === undefined) {
      onTabChange(null);
      void run();
      return;
    }
    void run().then(() => contributions.reload(contributor));
  };

  // Keyboard navigation can activate a result outside the mounted window.
  const handleAction = (value: string) => {
    const entry = entries.find((candidate) => candidate.value === value);
    if (!entry || entry.disabled) return;
    switch (entry.kind) {
      case "action":
        runAction(entry.item);
        return;
      case "extension":
        runExtensionItem(entry.contributor, entry.item);
        return;
      case "file":
        onTabChange(null);
        if (entry.absolute || looksLikeAbsolutePath(entry.path)) {
          props.onOpenExternalFile(entry.path);
        } else props.onOpenWorkspaceFile(entry.path);
        return;
      case "setting":
        onTabChange(null);
        props.onOpenSetting({ page: entry.page, anchor: entry.anchor });
        return;
      case "thread":
        onTabChange(null);
        props.onOpenThread(entry.sessionId);
        return;
      case "authorization": {
        const { extension, search } = entry.contributor;
        const authorization = extension.authorizations?.find(
          ({ id }) => id === search.authorization,
        );
        if (!authorization) return;
        onTabChange(null);
        // The runtime reports the failure.
        props
          .onInvokeExtensionAction({
            id: extension.id,
            actionId: authorization.action,
            params: { authorizationId: authorization.id },
          })
          .catch(() => {});
      }
    }
  };

  const currentOf = (item: ActionPickerItem) => {
    switch (item.kind) {
      case "appearance-menu":
        return t(
          appearance === "system"
            ? "settings.appearanceSystem"
            : appearance === "light"
              ? "settings.appearanceLight"
              : "settings.appearanceDark",
        );
      case "locale-menu":
        return isLanguagePreference(localePreference)
          ? t(LOCALE_LABEL_KEYS[localePreference])
          : localePreference;
      case "appearance-option":
        return item.value === appearance;
      case "locale-option":
        return item.value === localePreference;
      default:
        return undefined;
    }
  };

  const renderEntry = (entry: PickerEntry) => {
    switch (entry.kind) {
      case "action":
        return <ActionPickerRow item={entry.item} current={currentOf(entry.item)} />;
      case "file":
        return (
          <WorkspaceFilePickerRow
            path={entry.path}
            openPathLabel={entry.absolute ? entry.label : undefined}
          />
        );
      case "setting": {
        const { icon: Icon, pageTitle } = entry;
        return (
          <QuickPickerRow
            icon={<Icon className={QUICK_PICKER_ICON_CLASS} aria-hidden strokeWidth={1.75} />}
            title={entry.label}
            parent={pageTitle}
          />
        );
      }
      case "thread":
        return (
          <QuickPickerRow
            icon={
              <MessageCircle className={QUICK_PICKER_ICON_CLASS} aria-hidden strokeWidth={1.75} />
            }
            title={entry.label}
            parent={entry.workspace}
          />
        );
      default: {
        const { extension, search } = entry.contributor;
        const item = entry.kind === "extension" ? entry.item : undefined;
        const icon = item?.icon ?? search.icon;
        return (
          <QuickPickerRow
            icon={
              icon && (
                <ExtensionTabIcon
                  extensionId={extension.id}
                  icon={icon}
                  className={QUICK_PICKER_ICON_CLASS}
                />
              )
            }
            title={entry.label}
            parent={item?.label}
            detail={item?.description}
            value={item?.value}
            submenu={!!item?.submenu}
            checked={item?.checked}
          />
        );
      }
    }
  };

  const placeholder =
    menu?.placeholder ??
    (source && isBuiltInSource(source)
      ? t(SOURCES[source].placeholder)
      : (!menu && owner?.search.placeholder) || t("common.search"));
  const renderEmpty = () => {
    if (owner) {
      if (contributions.loading || loadMore) {
        return <CommandEmpty className="text-muted-foreground">{t("common.loading")}</CommandEmpty>;
      }
      return (
        <CommandEmpty>
          {contributions.failed
            ? t("quickPicker.loadFailed")
            : (!menu && owner.search.emptyMessage) || t("app.noMatches")}
        </CommandEmpty>
      );
    }
    // Extensions can still add results. They appear without a hint that they are loading.
    if ((contributions.loading || loadMore) && !emptyMessage) return null;
    return (
      <CommandEmpty>
        {emptyMessage ??
          t(source && isBuiltInSource(source) ? SOURCES[source].empty : "app.noMatches")}
      </CommandEmpty>
    );
  };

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
        const index = tabs.findIndex(({ id }) => id === tab);
        onTabChange(tabs[(index + offset + tabs.length) % tabs.length]!.id);
      }}
    >
      <div role="tabpanel" id={id} aria-labelledby={id + tab} className="min-h-0 flex-1">
        <Command
          {...commandProps}
          filter={false}
          aria-label={tabs.find(({ id }) => id === tab)?.label}
          query={query}
          onQueryChange={(next) =>
            menu
              ? setMenus((current) => [...current.slice(0, -1), { ...menu, query: next }])
              : setRootQuery(next)
          }
          onAction={handleAction}
          className="pb-1"
        >
          <CommandInput
            ref={inputRef}
            placeholder={placeholder}
            showBack={!!menu}
            onBack={goBack}
            backLabel={t("actionPicker.back")}
            onKeyDown={(event) => {
              if (menu && event.key === "Backspace" && !query && !event.nativeEvent.isComposing) {
                event.preventDefault();
                goBack();
              }
            }}
          />
          <CommandList ref={listRef} className="min-h-0 flex-1">
            {renderRows((entry, index) => (
              <CommandItem
                value={entry.value}
                label={entry.label}
                index={index}
                disabled={entry.disabled}
              >
                {renderEntry(entry)}
              </CommandItem>
            ))}
            {entries.length && atEnd && loadMore ? (
              <div className="flex h-9 items-center justify-center text-muted-foreground">
                <Spinner />
              </div>
            ) : entries.length && owner && contributions.failed ? (
              <div className="flex h-9 items-center justify-center text-sm text-muted-foreground">
                {t("quickPicker.loadFailed")}
              </div>
            ) : null}
            {entries.length ? null : renderEmpty()}
          </CommandList>
        </Command>
      </div>
      <div
        role="tablist"
        aria-label={t("common.search")}
        className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-t border-border/60 px-1.5 no-scrollbar"
      >
        {tabs.map(({ id: value, label }) => (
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
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const QuickPickerDialog = memo(
  function QuickPickerDialog(props: QuickPickerDialogProps) {
    const { t } = useTranslation();
    const menuBackRef = useRef<(() => boolean) | null>(null);
    const { extensionsList } = props.snapshot ?? {};
    const extensions = useMemo(() => listExtensionSearchSources(extensionsList), [extensionsList]);
    const contribution = extensions.find(({ id }) => id === props.tab)?.search;
    // The extension behind an open tab can be removed or turned off.
    const tab =
      props.tab && (props.tab === "all" || isBuiltInSource(props.tab) || contribution)
        ? props.tab
        : props.tab && "all";
    const source = tab && isBuiltInSource(tab) ? SOURCES[tab] : null;
    return (
      <CommandDialog
        className="h-[min(32rem,calc(100dvh-2rem))] sm:max-w-[min(48rem,calc(100%-2rem))]"
        open={tab !== null}
        onOpenChange={(next, details) => {
          if (details.reason === "escape-key" && menuBackRef.current?.()) {
            details.cancel();
            return;
          }
          if (!next) props.onTabChange(null);
        }}
        title={contribution?.name ?? t(source?.title ?? "common.search")}
        description={contribution?.description ?? (source ? t(source.description) : undefined)}
      >
        {tab ? (
          <PickerContent {...props} tab={tab} extensions={extensions} menuBackRef={menuBackRef} />
        ) : null}
      </CommandDialog>
    );
  },
  (prev, next) => prev.tab === null && next.tab === null,
);
