import { defaultResources } from "@spiritagent/i18n/resources";
import {
  LANGUAGE_PREFERENCE_OPTIONS,
  LOCALE_LABEL_KEYS,
  type LanguagePreference,
} from "@spiritagent/i18n/ui-locale";
import { STATIC_SLASH_COMMANDS, type SkillSlashSuggestion } from "@spiritagent/ui/composer";
import type { AppearancePreference } from "@/lib/appearance";

const en = defaultResources["en-US"].translation;

export type ActionPaletteTranslate = (key: string) => string;

export type ActionPaletteGroup = "thread" | "mode" | "workspace" | "appearance";

export type ActionPaletteView = "root" | "appearance" | "locale" | "tasks";

export const ACTION_PALETTE_GROUP_ORDER: readonly ActionPaletteGroup[] = [
  "thread",
  "mode",
  "workspace",
  "appearance",
] as const;

export const ACTION_PALETTE_GROUP_LABEL_KEYS: Record<ActionPaletteGroup, string> = {
  thread: "actionPalette.group.thread",
  mode: "actionPalette.group.mode",
  workspace: "actionPalette.group.workspace",
  appearance: "actionPalette.group.appearance",
};

const APPEARANCE_OPTION_DEFS: ReadonlyArray<{ value: AppearancePreference; labelKey: string }> = [
  { value: "system", labelKey: "settings.appearanceSystem" },
  { value: "light", labelKey: "settings.appearanceLight" },
  { value: "dark", labelKey: "settings.appearanceDark" },
];

export type NewThreadActionPaletteItem = {
  id: "action:new-thread";
  kind: "new-thread";
  group: "thread";
  labelKey: "threadSidebar.newThread";
};

export type AppearanceMenuActionPaletteItem = {
  id: "action:appearance-menu";
  kind: "appearance-menu";
  group: "appearance";
  labelKey: "actionPalette.appearance";
};

export type LocaleMenuActionPaletteItem = {
  id: "action:locale-menu";
  kind: "locale-menu";
  group: "appearance";
  labelKey: "actionPalette.language";
};

export type AppearanceOptionActionPaletteItem = {
  id: `action:appearance:${AppearancePreference}`;
  kind: "appearance-option";
  value: AppearancePreference;
  labelKey: string;
};

export type LocaleOptionActionPaletteItem = {
  id: `action:locale:${LanguagePreference}`;
  kind: "locale-option";
  value: LanguagePreference;
  labelKey: string;
};

export type TaskMenuActionPaletteItem = {
  id: "action:run-task";
  kind: "task-menu";
  group: "workspace";
  labelKey: "actionPalette.runTask";
};

export type TaskOptionActionPaletteItem = {
  id: `action:task:${string}`;
  kind: "task-option";
  taskKey: string;
  label: string;
  detail?: string;
  iconId?: string;
};

export type SlashActionPaletteItem = SkillSlashSuggestion & {
  group: "thread" | "mode";
};

export type ActionPaletteItem =
  | NewThreadActionPaletteItem
  | SlashActionPaletteItem
  | AppearanceMenuActionPaletteItem
  | LocaleMenuActionPaletteItem
  | AppearanceOptionActionPaletteItem
  | LocaleOptionActionPaletteItem
  | TaskMenuActionPaletteItem
  | TaskOptionActionPaletteItem;

const NEW_THREAD_ITEM: NewThreadActionPaletteItem = {
  id: "action:new-thread",
  kind: "new-thread",
  group: "thread",
  labelKey: "threadSidebar.newThread",
};

const APPEARANCE_MENU_ITEM: AppearanceMenuActionPaletteItem = {
  id: "action:appearance-menu",
  kind: "appearance-menu",
  group: "appearance",
  labelKey: "actionPalette.appearance",
};

const LOCALE_MENU_ITEM: LocaleMenuActionPaletteItem = {
  id: "action:locale-menu",
  kind: "locale-menu",
  group: "appearance",
  labelKey: "actionPalette.language",
};

const TASK_MENU_ITEM: TaskMenuActionPaletteItem = {
  id: "action:run-task",
  kind: "task-menu",
  group: "workspace",
  labelKey: "actionPalette.runTask",
};

const MODE_SLASH_KINDS = new Set<SkillSlashSuggestion["kind"]>(["loop", "plan", "ask", "debug"]);

function slashPaletteGroup(kind: SkillSlashSuggestion["kind"]): "thread" | "mode" {
  return MODE_SLASH_KINDS.has(kind) ? "mode" : "thread";
}

const ROOT_ITEMS: ActionPaletteItem[] = [
  NEW_THREAD_ITEM,
  ...STATIC_SLASH_COMMANDS.map((command): SlashActionPaletteItem => ({
    ...command,
    group: slashPaletteGroup(command.kind),
  })),
  APPEARANCE_MENU_ITEM,
  LOCALE_MENU_ITEM,
];

const APPEARANCE_OPTION_ITEMS: AppearanceOptionActionPaletteItem[] = APPEARANCE_OPTION_DEFS.map(
  (opt) => ({
    id: `action:appearance:${opt.value}`,
    kind: "appearance-option",
    value: opt.value,
    labelKey: opt.labelKey,
  }),
);

const LOCALE_OPTION_ITEMS: LocaleOptionActionPaletteItem[] = LANGUAGE_PREFERENCE_OPTIONS.map(
  (lang) => ({
    id: `action:locale:${lang}`,
    kind: "locale-option",
    value: lang,
    labelKey: LOCALE_LABEL_KEYS[lang],
  }),
);

/** English search aliases for endonym labels in the command palette. */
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

function matchesQuery(haystack: string, query: string): boolean {
  return haystack.toLowerCase().includes(query.trim().toLowerCase());
}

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

function actionPaletteSearchText(item: ActionPaletteItem, t: ActionPaletteTranslate): string {
  if (
    item.kind === "new-thread" ||
    item.kind === "appearance-menu" ||
    item.kind === "locale-menu"
  ) {
    return withEnglishSearchText(t(item.labelKey), item.labelKey);
  }

  if (item.kind === "task-menu") {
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

  const parts = [item.name, item.paletteName, item.alias.slice(1)].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  if (item.descriptionKey) {
    parts.push(withEnglishSearchText(t(item.descriptionKey), item.descriptionKey));
  }
  if (item.description) {
    parts.push(item.description);
  }
  return parts.join(" ");
}

function filterByQuery(
  items: readonly ActionPaletteItem[],
  query: string,
  t: ActionPaletteTranslate,
): ActionPaletteItem[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [...items];
  }
  return items.filter((item) => matchesQuery(actionPaletteSearchText(item, t), trimmed));
}

export function buildActionPaletteItems(
  query: string,
  t: ActionPaletteTranslate,
  view: ActionPaletteView = "root",
): ActionPaletteItem[] {
  if (view === "appearance") {
    return filterByQuery(APPEARANCE_OPTION_ITEMS, query, t);
  }
  if (view === "locale") {
    return filterByQuery(LOCALE_OPTION_ITEMS, query, t);
  }
  return filterByQuery(ROOT_ITEMS, query, t);
}

export type ActionPaletteTaskItem = {
  key: string;
  label: string;
  detail?: string;
  iconId?: string;
};

export function buildTaskOptionItems(
  taskItems: readonly ActionPaletteTaskItem[],
  query: string,
): TaskOptionActionPaletteItem[] {
  const trimmed = query.trim();
  const filtered = !trimmed
    ? [...taskItems]
    : taskItems.filter((item) => matchesQuery(`${item.label} ${item.detail ?? ""}`, trimmed));
  return filtered.map((item) => ({
    id: `action:task:${item.key}`,
    kind: "task-option",
    taskKey: item.key,
    label: item.label,
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    ...(item.iconId !== undefined ? { iconId: item.iconId } : {}),
  }));
}

/**
 * Root/tasks composition with injected task data: the tasks view lists task options, and
 * the Run Task root row appears (subject to the query) only while any valid task exists.
 */
export function buildActionPaletteItemsWithTasks(
  query: string,
  t: ActionPaletteTranslate,
  view: ActionPaletteView,
  taskItems: readonly ActionPaletteTaskItem[],
): ActionPaletteItem[] {
  if (view === "tasks") {
    return buildTaskOptionItems(taskItems, query);
  }
  const items = buildActionPaletteItems(query, t, view);
  if (view !== "root" || taskItems.length === 0) {
    return items;
  }
  return filterByQuery([TASK_MENU_ITEM], query, t).length > 0 ? [...items, TASK_MENU_ITEM] : items;
}

export function groupActionPaletteRootItems(
  items: readonly ActionPaletteItem[],
): Array<{ group: ActionPaletteGroup; items: ActionPaletteItem[] }> {
  const buckets = new Map<ActionPaletteGroup, ActionPaletteItem[]>();
  for (const group of ACTION_PALETTE_GROUP_ORDER) {
    buckets.set(group, []);
  }
  for (const item of items) {
    if (!("group" in item) || item.group == null) {
      continue;
    }
    buckets.get(item.group)?.push(item);
  }
  return ACTION_PALETTE_GROUP_ORDER.map((group) => ({
    group,
    items: buckets.get(group) ?? [],
  })).filter((entry) => entry.items.length > 0);
}

export function isNewThreadAction(item: ActionPaletteItem): item is NewThreadActionPaletteItem {
  return item.kind === "new-thread";
}

export function isAppearanceMenuAction(
  item: ActionPaletteItem,
): item is AppearanceMenuActionPaletteItem | LocaleMenuActionPaletteItem {
  return item.kind === "appearance-menu" || item.kind === "locale-menu";
}

export function isAppearanceOptionAction(
  item: ActionPaletteItem,
): item is AppearanceOptionActionPaletteItem {
  return item.kind === "appearance-option";
}

export function isLocaleOptionAction(
  item: ActionPaletteItem,
): item is LocaleOptionActionPaletteItem {
  return item.kind === "locale-option";
}

export function isSlashActionPaletteItem(item: ActionPaletteItem): item is SlashActionPaletteItem {
  return (
    item.kind === "export-session" ||
    item.kind === "compact" ||
    item.kind === "fork" ||
    item.kind === "side-chat" ||
    item.kind === "loop" ||
    item.kind === "plan" ||
    item.kind === "ask" ||
    item.kind === "debug" ||
    item.kind === "skill"
  );
}

export function isTaskMenuAction(item: ActionPaletteItem): item is TaskMenuActionPaletteItem {
  return item.kind === "task-menu";
}

export function isTaskOptionAction(item: ActionPaletteItem): item is TaskOptionActionPaletteItem {
  return item.kind === "task-option";
}
