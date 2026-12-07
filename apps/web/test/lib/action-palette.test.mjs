import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ACTION_PALETTE_GROUP_ORDER,
  buildActionPaletteItems,
  buildActionPaletteItemsWithTasks,
  groupActionPaletteRootItems,
} from "../../src/lib/action-palette.ts";
import { STATIC_SLASH_COMMANDS } from "@spiritagent/ui/composer";

const EN_LABELS = {
  "threadSidebar.newThread": "New Thread",
  "slash.createSkill": "Create or refine a SKILL.md with natural language",
  "slash.exportSession": "Export llm_history and API trace",
  "slash.compact": "Compact the current thread context",
  "slash.loop": "Run autonomously until finish_task",
  "slash.plan": "Plan without editing code",
  "slash.ask": "Read-only help",
  "slash.fork": "Fork the session at the latest assistant message into a new thread",
  "actionPalette.appearance": "Appearance",
  "actionPalette.language": "Language",
  "settings.appearanceSystem": "System",
  "settings.appearanceLight": "Light",
  "settings.appearanceDark": "Dark",
  "settings.langSystem": "System",
  "settings.langEnUS": "English (United States)",
  "settings.langZhHansCN": "简体中文（中国）",
  "settings.langZhHantTW": "繁體中文（台灣）",
  "settings.langJa": "日本語",
  "settings.langKo": "한국어",
  "settings.langDe": "Deutsch",
  "settings.langFr": "Français",
  "settings.langEs": "Español",
  "settings.langPtBR": "Português (Brasil)",
  "settings.langRu": "Русский",
};

const ZH_LABELS = {
  "threadSidebar.newThread": "新线程",
  "actionPalette.appearance": "外观",
  "actionPalette.language": "语言",
  "settings.appearanceSystem": "跟随系统",
  "settings.appearanceLight": "浅色",
  "settings.appearanceDark": "深色",
  "settings.langSystem": "跟随系统",
  "settings.langEnUS": "English (United States)",
  "settings.langZhHansCN": "简体中文（中国）",
  "settings.langZhHantTW": "繁體中文（台灣）",
  "settings.langJa": "日本語",
  "settings.langKo": "한국어",
  "settings.langDe": "Deutsch",
  "settings.langFr": "Français",
  "settings.langEs": "Español",
  "settings.langPtBR": "Português (Brasil)",
  "settings.langRu": "Русский",
};

function tEn(key) {
  return EN_LABELS[key] ?? key;
}

function tZh(key) {
  return ZH_LABELS[key] ?? key;
}

test("buildActionPaletteItems returns grouped root items including appearance menus", () => {
  const items = buildActionPaletteItems("", tEn);
  assert.equal(items[0]?.kind, "new-thread");
  assert.equal(items[0]?.group, "thread");
  assert.equal(items.length, 1 + STATIC_SLASH_COMMANDS.length + 2);
  assert.ok(items.some((item) => item.kind === "appearance-menu"));
  assert.ok(items.some((item) => item.kind === "locale-menu"));
  assert.equal(
    items.some((item) => item.kind === "skill"),
    false,
  );
  assert.equal(
    items.some((item) => "alias" in item && item.alias === "/start-implementing"),
    false,
  );

  const modeItem = items.find((item) => item.kind === "plan");
  assert.equal(modeItem?.group, "mode");
  const threadItem = items.find((item) => item.kind === "compact");
  assert.equal(threadItem?.group, "thread");
});

test("groupActionPaletteRootItems preserves thread mode appearance order", () => {
  const items = buildActionPaletteItems("", tEn);
  const grouped = groupActionPaletteRootItems(items);
  assert.deepEqual(
    grouped.map((entry) => entry.group),
    ACTION_PALETTE_GROUP_ORDER.filter((group) => group !== "workspace"),
  );
  assert.ok(grouped.find((entry) => entry.group === "appearance")?.items.length === 2);
});

test("buildActionPaletteItemsWithTasks hides the Run Task row when no tasks exist", () => {
  const root = buildActionPaletteItemsWithTasks("", tEn, "root", []);
  assert.equal(
    root.some((item) => item.kind === "task-menu"),
    false,
  );
  const grouped = groupActionPaletteRootItems(root);
  assert.equal(
    grouped.some((entry) => entry.group === "workspace"),
    false,
  );
  assert.deepEqual(buildActionPaletteItemsWithTasks("", tEn, "tasks", []), []);
});

const SAMPLE_TASK_ITEMS = [
  {
    key: "/repo/.spirit/tasks.json#build",
    label: "build",
    detail: "Builds everything",
    iconId: "gear",
  },
  { key: "/repo/.vscode/tasks.json#watch", label: "watch" },
];

test("buildActionPaletteItemsWithTasks lists the Run Task row inside a workspace group", () => {
  const root = buildActionPaletteItemsWithTasks("", tEn, "root", SAMPLE_TASK_ITEMS);
  const taskMenu = root.find((item) => item.kind === "task-menu");
  assert.ok(taskMenu);
  assert.equal(taskMenu.id, "action:run-task");
  assert.equal(taskMenu.group, "workspace");

  const grouped = groupActionPaletteRootItems(root);
  assert.deepEqual(
    grouped.map((entry) => entry.group),
    [...ACTION_PALETTE_GROUP_ORDER],
  );
  assert.deepEqual(
    grouped.find((entry) => entry.group === "workspace")?.items.map((item) => item.id),
    ["action:run-task"],
  );
});

test("buildActionPaletteItemsWithTasks applies the query to the Run Task row", () => {
  assert.equal(
    buildActionPaletteItemsWithTasks("zzz-no-match", tEn, "root", SAMPLE_TASK_ITEMS).some(
      (item) => item.kind === "task-menu",
    ),
    false,
  );
  assert.ok(
    buildActionPaletteItemsWithTasks("run task", tEn, "root", SAMPLE_TASK_ITEMS).some(
      (item) => item.kind === "task-menu",
    ),
  );
});

test("buildTaskOptionItems maps task items and filters by label and detail", () => {
  const options = buildActionPaletteItemsWithTasks("", tEn, "tasks", SAMPLE_TASK_ITEMS);
  assert.deepEqual(
    options.map((item) => [item.id, item.kind, item.label]),
    [
      ["action:task:/repo/.spirit/tasks.json#build", "task-option", "build"],
      ["action:task:/repo/.vscode/tasks.json#watch", "task-option", "watch"],
    ],
  );
  assert.equal(options[0]?.taskKey, "/repo/.spirit/tasks.json#build");
  assert.equal(options[0]?.detail, "Builds everything");
  assert.equal(options[0]?.iconId, "gear");
  assert.equal(options[1]?.detail, undefined);
  assert.equal(options[1]?.iconId, undefined);

  assert.deepEqual(
    buildActionPaletteItemsWithTasks("wat", tEn, "tasks", SAMPLE_TASK_ITEMS).map(
      (item) => item.label,
    ),
    ["watch"],
  );
  assert.deepEqual(
    buildActionPaletteItemsWithTasks("builds everything", tEn, "tasks", SAMPLE_TASK_ITEMS).map(
      (item) => item.label,
    ),
    ["build"],
  );
});

test("buildActionPaletteItems filters compact by prefix", () => {
  const items = buildActionPaletteItems("comp", tEn);
  assert.ok(items.some((item) => item.kind === "compact"));
  assert.equal(
    items.some((item) => item.kind === "loop"),
    false,
  );
});

test("buildActionPaletteItems matches localized new thread label", () => {
  const items = buildActionPaletteItems("新线程", tZh);
  assert.ok(items.some((item) => item.kind === "new-thread"));
});

test("buildActionPaletteItems matches slash description text", () => {
  const items = buildActionPaletteItems("plan without", tEn);
  assert.ok(items.some((item) => item.kind === "plan"));
});

test("buildActionPaletteItems appearance view only returns appearance options", () => {
  const items = buildActionPaletteItems("", tEn, "appearance");
  assert.ok(items.length >= 3);
  assert.ok(items.every((item) => item.kind === "appearance-option"));
  assert.equal(
    items.some((item) => item.kind === "new-thread"),
    false,
  );
});

test("buildActionPaletteItems appearance view filters by option label", () => {
  const items = buildActionPaletteItems("light", tEn, "appearance");
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "appearance-option");
  assert.equal(items[0]?.value, "light");
});

test("buildActionPaletteItems locale view only returns locale options", () => {
  const items = buildActionPaletteItems("", tEn, "locale");
  assert.ok(items.every((item) => item.kind === "locale-option"));
  assert.equal(items[0]?.value, "system");
  assert.ok(items.some((item) => item.kind === "locale-option" && item.value === "en-US"));
});

test("buildActionPaletteItems locale view filters by language label", () => {
  const byEnglish = buildActionPaletteItems("english", tEn, "locale");
  assert.ok(byEnglish.some((item) => item.kind === "locale-option" && item.value === "en-US"));
  assert.equal(
    byEnglish.some((item) => item.kind === "locale-option" && item.value === "zh-Hans-CN"),
    false,
  );

  const bySystem = buildActionPaletteItems("system", tEn, "locale");
  assert.equal(bySystem.length, 1);
  assert.equal(bySystem[0]?.value, "system");

  const byEndonym = buildActionPaletteItems("日本語", tEn, "locale");
  assert.ok(byEndonym.some((item) => item.kind === "locale-option" && item.value === "ja"));
  assert.equal(
    byEndonym.some((item) => item.kind === "locale-option" && item.value === "en-US"),
    false,
  );

  const byAlias = buildActionPaletteItems("japanese", tEn, "locale");
  assert.ok(byAlias.some((item) => item.kind === "locale-option" && item.value === "ja"));

  const byChinese = buildActionPaletteItems("chinese", tEn, "locale");
  assert.ok(byChinese.some((item) => item.kind === "locale-option" && item.value === "zh-Hans-CN"));
  assert.ok(byChinese.some((item) => item.kind === "locale-option" && item.value === "zh-Hant-TW"));
  assert.equal(
    byChinese.some((item) => item.kind === "locale-option" && item.value === "en-US"),
    false,
  );
});

test("buildActionPaletteItems root search matches appearance menu labels", () => {
  const items = buildActionPaletteItems("appearance", tEn);
  assert.ok(items.some((item) => item.kind === "appearance-menu"));
  assert.equal(
    items.some((item) => item.kind === "appearance-option"),
    false,
  );
});

test("buildActionPaletteItems matches English labels under Chinese UI", () => {
  assert.ok(
    buildActionPaletteItems("appearance", tZh).some((item) => item.kind === "appearance-menu"),
  );
  assert.ok(buildActionPaletteItems("new thread", tZh).some((item) => item.kind === "new-thread"));
  assert.ok(buildActionPaletteItems("language", tZh).some((item) => item.kind === "locale-menu"));
});

test("buildActionPaletteItems appearance view matches English under Chinese UI", () => {
  const items = buildActionPaletteItems("light", tZh, "appearance");
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "appearance-option");
  assert.equal(items[0]?.value, "light");
});

test("buildActionPaletteItems locale view matches endonym alias and code under Chinese UI", () => {
  const byLabel = buildActionPaletteItems("english", tZh, "locale");
  assert.ok(byLabel.some((item) => item.kind === "locale-option" && item.value === "en-US"));
  const byEndonym = buildActionPaletteItems("한국어", tZh, "locale");
  assert.ok(byEndonym.some((item) => item.kind === "locale-option" && item.value === "ko"));
  const byAlias = buildActionPaletteItems("korean", tZh, "locale");
  assert.ok(byAlias.some((item) => item.kind === "locale-option" && item.value === "ko"));
  const byChinese = buildActionPaletteItems("chinese", tZh, "locale");
  assert.ok(byChinese.some((item) => item.kind === "locale-option" && item.value === "zh-Hans-CN"));
  assert.ok(byChinese.some((item) => item.kind === "locale-option" && item.value === "zh-Hant-TW"));
  const byCode = buildActionPaletteItems("en-US", tZh, "locale");
  assert.ok(byCode.some((item) => item.kind === "locale-option" && item.value === "en-US"));
});
