import assert from "node:assert/strict";
import { test } from "vitest";

import { executeGroupChildCounts } from "../../src/lib/execute-tool-group.ts";
import {
  aggregateProcessToolCounts,
  collectProcessCategoryOrder,
  emptyProcessToolCounts,
} from "../../src/lib/process-tool-category.ts";
import { formatProcessSummary } from "../../src/lib/process-summary-format.ts";
import i18n from "../../src/lib/i18n.ts";

function categoryOf(toolName, headline = "") {
  return collectProcessCategoryOrder([{ toolName, headline }])[0];
}

test("process tool categories map known tools including subagent and create_automation", () => {
  assert.equal(categoryOf("read_file"), "explore");
  assert.equal(categoryOf("grep"), "explore");
  assert.equal(categoryOf("glob"), "explore");
  assert.equal(categoryOf("ls"), "explore");
  assert.equal(categoryOf("web_fetch"), "explore");
  assert.equal(categoryOf("web_search"), "explore");
  assert.equal(categoryOf("code_interpreter"), "other");
  assert.equal(categoryOf("dream_read"), "explore");
  assert.equal(categoryOf("dream_list"), "explore");
  assert.equal(categoryOf("todo_list"), "explore");
  assert.equal(categoryOf("create_file"), "create");
  assert.equal(categoryOf("create_automation"), "create");
  assert.equal(categoryOf("edit_file"), "edit");
  assert.equal(categoryOf("delete_file"), "delete");
  assert.equal(categoryOf("ask_questions"), "ask");
  assert.equal(categoryOf("get_diagnostics"), "diagnose");
  assert.equal(categoryOf("generate_image"), "generate");
  assert.equal(categoryOf("shell"), "run");
  assert.equal(categoryOf("subagent"), "delegate");
  assert.equal(categoryOf("tool_call", "Called"), "other");
});

test("process tool categories: apply_patch uses headline verb", () => {
  assert.equal(categoryOf("apply_patch", "Created"), "create");
  assert.equal(categoryOf("apply_patch", "Edited"), "edit");
  assert.equal(categoryOf("apply_patch", "删除"), "delete");
});

test("process tool categories: apply_patch recognizes zh-Hans-CN tense headlines", () => {
  assert.equal(categoryOf("apply_patch", "已创建"), "create");
  assert.equal(categoryOf("apply_patch", "创建中"), "create");
  assert.equal(categoryOf("apply_patch", "已编辑"), "edit");
  assert.equal(categoryOf("apply_patch", "编辑中"), "edit");
  assert.equal(categoryOf("apply_patch", "已删除"), "delete");
  assert.equal(categoryOf("apply_patch", "删除中"), "delete");
});

test("executeGroupChildCounts omits hidden finish_task and todo_write and counts inner subagent as delegate", () => {
  const { counts, order } = executeGroupChildCounts([
    { toolName: "read_file", phase: "succeeded", headline: "Read", detailLines: [] },
    { toolName: "todo_write", phase: "succeeded", headline: "Wrote TODO", detailLines: [] },
    { toolName: "subagent", phase: "succeeded", headline: "Subagent done", detailLines: [] },
    { toolName: "finish_task", phase: "succeeded", headline: "Finished", detailLines: [] },
  ]);
  assert.deepEqual(counts, {
    ...emptyProcessToolCounts(),
    explore: 1,
    delegate: 1,
  });
  assert.deepEqual(order, ["explore", "delegate"]);
});

test("aggregateProcessToolCounts counts each tool once", () => {
  const counts = aggregateProcessToolCounts([
    { toolName: "read_file", headline: "Viewed" },
    { toolName: "glob", headline: "Matched" },
    { toolName: "edit_file", headline: "Edited" },
  ]);
  assert.deepEqual(counts, {
    ...emptyProcessToolCounts(),
    explore: 2,
    edit: 1,
  });
});

test("formatProcessSummary: zh-Hans-CN joins up to three categories and truncates", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  const summary = formatProcessSummary(i18n.t.bind(i18n), {
    ...emptyProcessToolCounts(),
    explore: 2,
    create: 1,
    edit: 3,
    delete: 1,
    ask: 1,
  });
  assert.equal(summary, "2 次探索，1 次创建，3 次编辑，及更多");
});

test("formatProcessSummary: en uses plural labels", async () => {
  await i18n.changeLanguage("en-US");
  const summary = formatProcessSummary(i18n.t.bind(i18n), {
    ...emptyProcessToolCounts(),
    explore: 2,
    create: 1,
    edit: 2,
  });
  assert.equal(summary, "2 Explored, 1 Created, 2 Edited");
});

test("formatProcessSummary: empty counts returns empty string", () => {
  assert.equal(formatProcessSummary(i18n.t.bind(i18n), emptyProcessToolCounts()), "");
});

test("formatProcessSummary: shell uses ran label", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  assert.equal(
    formatProcessSummary(i18n.t.bind(i18n), { ...emptyProcessToolCounts(), run: 1 }),
    "1 次运行",
  );
  await i18n.changeLanguage("en-US");
  assert.equal(
    formatProcessSummary(i18n.t.bind(i18n), { ...emptyProcessToolCounts(), run: 2 }),
    "2 Ran",
  );
});

test("formatProcessSummary: read_file uses read label in English", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  assert.equal(
    formatProcessSummary(i18n.t.bind(i18n), { ...emptyProcessToolCounts(), explore: 1 }),
    "1 次探索",
  );
  await i18n.changeLanguage("en-US");
  assert.equal(
    formatProcessSummary(i18n.t.bind(i18n), { ...emptyProcessToolCounts(), explore: 2 }),
    "2 Explored",
  );
});
