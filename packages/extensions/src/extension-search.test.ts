import { expect, onTestFinished, test } from "vitest";

import { createHostExtensionManager } from "./index.js";
import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

const messages = {
  "en-US": {
    metadata: { displayName: "Notes", description: "Notes." },
    notes: "Notes",
    commands: "Note Commands",
    archive: "Archive Note",
    archiveHint: "Move it out of the list",
    keyword: "hide",
    choose: "Choose a folder",
  },
  "zh-Hans-CN": {
    metadata: { displayName: "笔记", description: "笔记。" },
    notes: "笔记",
    commands: "笔记命令",
    archive: "归档笔记",
    archiveHint: "移出列表",
    keyword: "隐藏",
    choose: "选择文件夹",
  },
};

const search = [
  {
    id: "notes",
    name: { message: "notes" },
    icon: { type: "spirit", name: "globe" },
    authorization: "account",
  },
  {
    id: "commands",
    name: { message: "commands" },
    tab: "actions",
    items: [
      {
        id: "archive",
        title: { message: "archive" },
        description: { message: "archiveHint" },
        keywords: [{ message: "keyword" }],
        submenu: { placeholder: { message: "choose" } },
        suggested: true,
      },
    ],
  },
];

const mainCode = `export function activate() {
  return {
    search: {
      notes: {
        query({ query, scope, path, cursor, workspaceRoot, signal, host }) {
          if (query === "hang") return new Promise(() => host.started());
          if (query === "malformed") return { groups: [{ items: [{ id: "a" }] }] };
          if (query === "blank") return { groups: [{ items: [{ id: " ", title: "A" }] }] };
          if (query === "twice") {
            const item = { id: "a", title: "A" };
            return { groups: [{ items: [item] }, { name: "B", items: [item] }] };
          }
          return {
            groups: [{
              name: scope,
              items: [{
                id: "a",
                title: JSON.stringify({ query, path, cursor, workspaceRoot }),
                checked: false,
                submenu: { placeholder: "More" },
                html: "<b>",
              }],
            }],
            cursor: "2",
          };
        },
        run({ id, path, host }) { host.ran([...path, id]); },
      },
    },
  };
}`;

async function install(contributed: unknown[] = search, main = mainCode) {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  await writePreparedExtension(preparedRoot, {
    name: "notes",
    messages,
    manifest: {
      requestedCapabilities: ["ui", "secret-storage"],
      secretSlots: ["token"],
      contributes: {
        authorizations: [
          {
            id: "account",
            displayName: { message: "notes" },
            action: "sign-in",
            secretSlots: ["token"],
          },
        ],
        ui: { search: contributed },
      },
    },
    mainCode: main,
  });
  const manager = createHostExtensionManager({ spiritDataDir });
  onTestFinished(() => manager.deactivateAll());
  const { id: extensionId } = await manager.installPreparedDirectory({
    preparedDirectoryPath: preparedRoot,
  });
  return { extensionId, manager };
}

test("search contributions are localized and stay searchable in English", async () => {
  const { manager, extensionId } = await install();
  const extension = await manager.get(extensionId, { locale: "zh-Hans-CN" });
  expect(extension?.manifest.contributes?.ui?.search).toEqual([
    {
      id: "notes",
      name: "笔记",
      icon: { type: "spirit", name: "globe" },
      authorization: "account",
    },
    {
      id: "commands",
      name: "笔记命令",
      tab: "actions",
      items: [
        {
          id: "archive",
          title: "归档笔记",
          description: "移出列表",
          submenu: { placeholder: "选择文件夹" },
          suggested: true,
          searchText: "归档笔记 Archive Note 移出列表 Move it out of the list 隐藏 hide",
        },
      ],
    },
  ]);
});

test.each([
  ["an unknown tab", { tab: "settings" }, /tab/],
  ["an undeclared authorization", { authorization: "other" }, /undeclared authorization: other/],
  ["a repeated item id", { items: [search[1]!.items![0], search[1]!.items![0]] }, /duplicate id/],
])("search contributions reject %s", async (_, override, message) => {
  await expect(install([{ ...search[0], ...override }])).rejects.toThrow(message);
});

test("queries and selections reach the provider with their place in the menu", async () => {
  const { manager, extensionId } = await install();
  const ran: string[][] = [];
  const request = {
    extensionId,
    contributionId: "notes",
    path: ["folder"],
    workspaceRoot: "/workspace",
    host: { ran: (ids: string[]) => ran.push(ids) },
  };
  const { signal } = new AbortController();
  const query = { ...request, signal, query: "plan", scope: "tab" as const, cursor: "1" };
  expect(await manager.querySearch(query)).toEqual({
    groups: [
      {
        name: "tab",
        items: [
          {
            id: "a",
            title: JSON.stringify({
              query: "plan",
              path: ["folder"],
              cursor: "1",
              workspaceRoot: "/workspace",
            }),
            checked: false,
            submenu: { placeholder: "More" },
          },
        ],
      },
    ],
    cursor: "2",
  });
  await manager.runSearchItem({ ...request, id: "a" });
  expect(ran).toEqual([["folder", "a"]]);

  await expect(manager.querySearch({ ...query, query: "malformed" })).rejects.toThrow(/title/);
  await expect(manager.querySearch({ ...query, query: "blank" })).rejects.toThrow(/need an id/);
  await expect(manager.querySearch({ ...query, query: "twice" })).rejects.toThrow(/Duplicate/);
  await expect(manager.querySearch({ ...query, contributionId: "other" })).rejects.toThrow(
    /does not declare the search/,
  );
});

test("aborting a query does not wait for the extension to activate", async () => {
  const { manager, extensionId } = await install(
    search,
    "export const activate = () => new Promise(() => {});",
  );
  await expect(
    manager.querySearch({
      extensionId,
      contributionId: "notes",
      path: [],
      workspaceRoot: "",
      query: "",
      scope: "tab",
      host: {},
      signal: AbortSignal.timeout(50),
    }),
  ).rejects.toThrow("timeout");
});

test("aborting a query does not wait for a provider that ignores its signal", async () => {
  const { manager, extensionId } = await install();
  const controller = new AbortController();
  await expect(
    manager.querySearch({
      extensionId,
      contributionId: "notes",
      path: [],
      workspaceRoot: "",
      query: "hang",
      scope: "tab",
      host: { started: () => controller.abort(new Error("Replaced")) },
      signal: controller.signal,
    }),
  ).rejects.toThrow("Replaced");
});
