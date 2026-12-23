import { defaultResources } from "@spiritagent/i18n/resources";
import {
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  type LanguagePreference,
} from "@spiritagent/i18n/ui-locale";
import { STATIC_SLASH_COMMANDS, type SlashAction } from "@spiritagent/ui/composer";
import type { AppearancePreference } from "@/lib/appearance";
import { matchesSearchWords, normalizeSearchText, searchWords } from "@/lib/search-words";

const en = defaultResources["en-US"].translation;

type ActionPickerTranslate = (key: string) => string;

type ActionPickerGroup = "thread" | "workspace" | "appearance";

export type ActionPickerView = "root" | "appearance" | "locale" | "tasks";

const ACTION_PICKER_GROUP_ORDER: readonly ActionPickerGroup[] = [
  "thread",
  "workspace",
  "appearance",
] as const;

export const ACTION_PICKER_GROUP_LABEL_KEYS: Record<ActionPickerGroup, string> = {
  thread: "actionPicker.group.thread",
  workspace: "actionPicker.group.workspace",
  appearance: "actionPicker.group.appearance",
};

const APPEARANCE_OPTION_DEFS: ReadonlyArray<{ value: AppearancePreference; labelKey: string }> = [
  { value: "system", labelKey: "settings.appearanceSystem" },
  { value: "light", labelKey: "settings.appearanceLight" },
  { value: "dark", labelKey: "settings.appearanceDark" },
];

type NewThreadActionPickerItem = {
  id: "action:new-thread";
  kind: "new-thread";
  group: "thread";
  labelKey: "threadSidebar.newThread";
};

type AppearanceMenuActionPickerItem = {
  id: "action:appearance-menu";
  kind: "appearance-menu";
  group: "appearance";
  labelKey: "actionPicker.appearance";
};

type LocaleMenuActionPickerItem = {
  id: "action:locale-menu";
  kind: "locale-menu";
  group: "appearance";
  labelKey: "actionPicker.language";
};

type AppearanceOptionActionPickerItem = {
  id: `action:appearance:${AppearancePreference}`;
  kind: "appearance-option";
  value: AppearancePreference;
  labelKey: string;
};

type LocaleOptionActionPickerItem = {
  id: `action:locale:${LanguagePreference}`;
  kind: "locale-option";
  value: LanguagePreference;
  labelKey: string;
};

type TaskMenuActionPickerItem = {
  id: "action:run-task";
  kind: "task-menu";
  group: "workspace";
  labelKey: "actionPicker.runTask";
};

type TaskOptionActionPickerItem = {
  id: `action:task:${string}`;
  kind: "task-option";
  taskKey: string;
  label: string;
  detail?: string;
  iconId?: string;
};

type SlashActionPickerItem = SlashAction & {
  group: "thread";
};

export type ActionPickerItem =
  | NewThreadActionPickerItem
  | SlashActionPickerItem
  | AppearanceMenuActionPickerItem
  | LocaleMenuActionPickerItem
  | AppearanceOptionActionPickerItem
  | LocaleOptionActionPickerItem
  | TaskMenuActionPickerItem
  | TaskOptionActionPickerItem;

const NEW_THREAD_ITEM: NewThreadActionPickerItem = {
  id: "action:new-thread",
  kind: "new-thread",
  group: "thread",
  labelKey: "threadSidebar.newThread",
};

const APPEARANCE_MENU_ITEM: AppearanceMenuActionPickerItem = {
  id: "action:appearance-menu",
  kind: "appearance-menu",
  group: "appearance",
  labelKey: "actionPicker.appearance",
};

const LOCALE_MENU_ITEM: LocaleMenuActionPickerItem = {
  id: "action:locale-menu",
  kind: "locale-menu",
  group: "appearance",
  labelKey: "actionPicker.language",
};

const TASK_MENU_ITEM: TaskMenuActionPickerItem = {
  id: "action:run-task",
  kind: "task-menu",
  group: "workspace",
  labelKey: "actionPicker.runTask",
};

const ROOT_ITEMS: ActionPickerItem[] = [
  NEW_THREAD_ITEM,
  ...STATIC_SLASH_COMMANDS.map((command): SlashActionPickerItem => ({
    ...command,
    group: "thread",
  })),
  APPEARANCE_MENU_ITEM,
  LOCALE_MENU_ITEM,
];

const APPEARANCE_OPTION_ITEMS: AppearanceOptionActionPickerItem[] = APPEARANCE_OPTION_DEFS.map(
  (opt) => ({
    id: `action:appearance:${opt.value}`,
    kind: "appearance-option",
    value: opt.value,
    labelKey: opt.labelKey,
  }),
);

const LOCALE_OPTION_ITEMS: LocaleOptionActionPickerItem[] = LANGUAGE_PREFERENCE_OPTIONS.map(
  (lang) => ({
    id: `action:locale:${lang}`,
    kind: "locale-option",
    value: lang,
    labelKey: LOCALE_LABEL_KEYS[lang],
  }),
);

/** English search aliases for endonym labels in the Actions menu. */
const LOCALE_SEARCH_ALIASES: Record<LanguagePreference, string> = {
  system: "System OS default",
  "en-US": "English United States",
  "zh-Hans-CN": "Simplified Chinese Chinese China",
  "zh-Hant-TW": "Traditional Chinese Chinese Taiwan",
  ja: "Japanese",
  ko: "Korean",
  de: "German",
  fr: "French",
  es: "Spanish",
  "pt-BR": "Brazilian Portuguese Portuguese Brazil",
  ru: "Russian",
  ar: "Arabic",
};

function englishCopy(key: string): string {
  let current: unknown = en;
  for (const part of key.split(".")) {
    if (current == null || typeof current !== "object" || !(part in current)) {
      return "";
    }
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : "";
}

function withEnglishSearchText(localized: string, englishKey: string): string {
  const english = englishCopy(englishKey);
  if (!english || english === localized) {
    return localized;
  }
  return `${localized} ${english}`;
}

function actionPickerSearchText(item: ActionPickerItem, t: ActionPickerTranslate): string {
  if (
    item.kind === "new-thread" ||
    item.kind === "appearance-menu" ||
    item.kind === "locale-menu" ||
    item.kind === "task-menu"
  ) {
    return withEnglishSearchText(t(item.labelKey), item.labelKey);
  }

  if (item.kind === "task-option") {
    return `${item.label} ${item.detail ?? ""}`;
  }

  if (item.kind === "appearance-option") {
    return `${withEnglishSearchText(t(item.labelKey), item.labelKey)} ${item.value}`;
  }

  if (item.kind === "locale-option") {
    return `${t(item.labelKey)} ${LOCALE_SEARCH_ALIASES[item.value]} ${item.value}`;
  }

  const parts = [item.name, item.alias.slice(1)];
  if (item.descriptionKey) {
    parts.push(withEnglishSearchText(t(item.descriptionKey), item.descriptionKey));
  }
  if (item.description) {
    parts.push(item.description);
  }
  return parts.join(" ");
}

function filterByQuery(
  items: readonly ActionPickerItem[],
  query: string,
  t: ActionPickerTranslate,
): ActionPickerItem[] {
  const words = searchWords(query);
  if (words.length === 0) {
    return [...items];
  }
  return items.filter((item) =>
    matchesSearchWords(normalizeSearchText(actionPickerSearchText(item, t)), words),
  );
}

export type ActionPickerTaskItem = {
  key: string;
  label: string;
  detail?: string;
  iconId?: string;
};

export function buildActionPickerItems(
  query: string,
  t: ActionPickerTranslate,
  view: ActionPickerView = "root",
  taskItems: readonly ActionPickerTaskItem[] = [],
): ActionPickerItem[] {
  switch (view) {
    case "appearance":
      return filterByQuery(APPEARANCE_OPTION_ITEMS, query, t);
    case "locale":
      return filterByQuery(LOCALE_OPTION_ITEMS, query, t);
    case "tasks": {
      const tasks = taskItems.map((item): TaskOptionActionPickerItem => ({
        id: `action:task:${item.key}`,
        kind: "task-option",
        taskKey: item.key,
        label: item.label,
        ...(item.detail !== undefined ? { detail: item.detail } : {}),
        ...(item.iconId !== undefined ? { iconId: item.iconId } : {}),
      }));
      return filterByQuery(tasks, query, t);
    }
    case "root":
      return filterByQuery(
        taskItems.length ? [...ROOT_ITEMS, TASK_MENU_ITEM] : ROOT_ITEMS,
        query,
        t,
      );
  }
}

export function groupActionPickerRootItems(
  items: readonly ActionPickerItem[],
): Array<{ group: ActionPickerGroup; items: ActionPickerItem[] }> {
  const buckets = new Map<ActionPickerGroup, ActionPickerItem[]>();
  for (const group of ACTION_PICKER_GROUP_ORDER) {
    buckets.set(group, []);
  }
  for (const item of items) {
    if (!("group" in item) || item.group == null) {
      continue;
    }
    buckets.get(item.group)?.push(item);
  }
  return ACTION_PICKER_GROUP_ORDER.map((group) => ({
    group,
    items: buckets.get(group) ?? [],
  })).filter((entry) => entry.items.length > 0);
}

export function isNewThreadAction(item: ActionPickerItem): item is NewThreadActionPickerItem {
  return item.kind === "new-thread";
}

export function isAppearanceMenuAction(
  item: ActionPickerItem,
): item is AppearanceMenuActionPickerItem | LocaleMenuActionPickerItem {
  return item.kind === "appearance-menu" || item.kind === "locale-menu";
}

export function isAppearanceOptionAction(
  item: ActionPickerItem,
): item is AppearanceOptionActionPickerItem {
  return item.kind === "appearance-option";
}

export function isLocaleOptionAction(item: ActionPickerItem): item is LocaleOptionActionPickerItem {
  return item.kind === "locale-option";
}

export function isSlashActionPickerItem(item: ActionPickerItem): item is SlashActionPickerItem {
  return (
    item.kind === "export-session" ||
    item.kind === "compact" ||
    item.kind === "fork" ||
    item.kind === "side-chat" ||
    item.kind === "skill"
  );
}

export function isTaskMenuAction(item: ActionPickerItem): item is TaskMenuActionPickerItem {
  return item.kind === "task-menu";
}

export function isTaskOptionAction(item: ActionPickerItem): item is TaskOptionActionPickerItem {
  return item.kind === "task-option";
}
