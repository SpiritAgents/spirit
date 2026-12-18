import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { createHostExtensionManager } from "./index.js";
import {
  createExecutionGate,
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

const authorizeModule = `export function activate() {
  return {
    actions: {
      async authorize(context) {
        await context.secrets.set("oauthAccessToken", "private-token");
        return {
          actionId: context.actionId,
          params: context.params,
          extensionId: context.host.boundExtensionId,
        };
      },
    },
  };
}`;

async function installAction({
  mainCode = authorizeModule,
  authorizationSlots = ["oauthAccessToken"],
  origins,
}: { mainCode?: string; authorizationSlots?: string[]; origins?: string[] } = {}) {
  const { spiritDataDir, preparedRoot } = await createExtensionWorkspace();
  const ui = origins && {
    pages: [
      {
        id: "overview",
        name: { message: "desktop.pages.main.name" },
        path: "page.html",
        icon: { type: "spirit", name: "globe" },
      },
    ],
    tabs: [
      {
        id: "notes",
        name: { message: "desktop.tabs.notes.name" },
        path: "page.html",
        icon: { type: "spirit", name: "globe" },
        authorization: "oauth",
      },
    ],
    views: [{ id: "authorize", path: "page.html" }],
    linkHandlers: [{ id: "notes", tab: "notes", origins }],
  };
  await writePreparedExtension(preparedRoot, {
    name: "action-demo",
    manifest: {
      requestedCapabilities: ui ? ["secret-storage", "ui"] : ["secret-storage"],
      secretSlots: ["oauthAccessToken"],
      contributes: {
        authorizations: [{ id: "oauth", action: "authorize", secretSlots: authorizationSlots }],
        ui,
      },
    },
    mainCode,
    files: ui ? { "page.html": "<!doctype html>" } : {},
  });
  const values = new Map<string, string>();
  const manager = createHostExtensionManager({
    spiritDataDir,
    stateStore: {
      async loadSettings() {
        return {};
      },
      async saveSettings() {},
      async saveSecret(_id, key, value) {
        values.set(key, value);
      },
      async loadSecret(_id, key) {
        return values.get(key);
      },
      async deleteSecret(_id, key) {
        values.delete(key);
      },
    },
  });
  onTestFinished(() => manager.deactivateAll());
  const { id: extensionId } = await manager.installPreparedDirectory({
    preparedDirectoryPath: preparedRoot,
  });
  return { extensionId, manager, values };
}

test("declared actions receive scoped host, params, and secrets", async () => {
  const { manager, extensionId, values } = await installAction();
  const host = {
    forExtension(extensionId: string) {
      return { boundExtensionId: extensionId };
    },
  };
  const result = await manager.invokeAction({
    extensionId,
    actionId: "authorize",
    params: { authorizationId: "oauth" },
    host,
  });
  assert.deepEqual(result, {
    actionId: "authorize",
    params: { authorizationId: "oauth" },
    extensionId,
  });
  assert.equal(values.get("oauthAccessToken"), "private-token");

  await assert.rejects(
    () => manager.invokeAction({ extensionId, actionId: "missing", host }),
    /does not declare the action/,
  );
});

test("authorization declarations must reference declared secret slots", async () => {
  await assert.rejects(
    installAction({ authorizationSlots: ["missing"] }),
    /references an undeclared secret slot: missing/,
  );
});

test("authorization configuration reports only secret presence", async () => {
  const { manager, extensionId, values } = await installAction();
  assert.deepEqual(await manager.getAuthorizationConfigurations(extensionId), { oauth: false });
  values.set("oauthAccessToken", "not-returned-by-the-api");
  assert.deepEqual(await manager.getAuthorizationConfigurations(extensionId), { oauth: true });
});

test("disabling an extension cancels its action and rejects late secret writes", async () => {
  const { manager, extensionId, values } = await installAction({
    mainCode: `export function activate() { return { actions: { async authorize(context) {
      await context.host.wait();
      await context.secrets.set("oauthAccessToken", "must-not-be-written");
    } } }; }`,
  });
  const { wait, entered, release } = createExecutionGate();
  const action = manager.invokeAction({ extensionId, actionId: "authorize", host: { wait } });
  await entered;
  await manager.setEnabled(extensionId, false);
  release();
  await assert.rejects(action, /abort/i);
  assert.equal(values.size, 0);
});

test("concurrent callers share activation and disabling cancels activation in flight", async () => {
  const { manager, extensionId, values } = await installAction({
    mainCode: `export async function activate(context) {
      await context.host.wait();
      await context.secrets.set("oauthAccessToken", "must-not-be-written");
      return { actions: { authorize() { return true; } } };
    }`,
  });
  const { wait, entered, release } = createExecutionGate();
  const request = { extensionId, actionId: "authorize", host: { wait } };
  const results = Promise.allSettled([
    manager.invokeAction(request),
    manager.invokeAction(request),
  ]);
  await entered;
  await manager.setEnabled(extensionId, false);
  release();
  assert.ok((await results).every((result) => result.status === "rejected"));
  assert.equal(wait.mock.calls.length, 1);
  assert.equal(values.size, 0);
});

test("re-enabling an owner isolates new pages from late events and replies", async () => {
  const { manager, extensionId } = await installAction({
    origins: ["https://example.test"],
    mainCode: `export function activate(context) {
      return {
        async onPageRequest(request) {
          if (request.method === "wait") await context.host.wait();
          context.host.pages.emit("changed", request.method);
          request.host.pages.emit("refreshed", request.method);
          return request.method;
        }
      };
    }`,
  });
  const { wait, entered, release } = createExecutionGate();
  const events: string[] = [];
  const request = {
    kind: "page" as const,
    extensionId,
    contributionId: "overview",
    instanceId: "old",
    context: { workspaceRoot: "/workspace", sessionKey: "session", branch: "main" },
    host: {
      wait,
      pages: { emit: (event: string, value: string) => events.push(`${event}:${value}`) },
    },
  };
  const pending = manager.invokePageRequest({ ...request, method: "wait" });
  await entered;
  await manager.setEnabled(extensionId, false);
  await manager.setEnabled(extensionId, true);
  assert.equal(
    await manager.invokePageRequest({ ...request, instanceId: "new", method: "read" }),
    "read",
  );
  release();
  await assert.rejects(pending, /abort/i);
  assert.deepEqual(events, ["changed:read", "refreshed:read"]);
});

test("actions without UI permissions cannot emit page events", async () => {
  const { manager, extensionId } = await installAction({
    mainCode: `export function activate() {
      return { actions: { authorize({ host }) { host.pages.emit("update"); } } };
    }`,
  });
  await assert.rejects(
    manager.invokeAction({
      extensionId,
      actionId: "authorize",
      host: { pages: { emit: () => assert.fail("An undeclared capability reached the host") } },
    }),
    /"ui" capability/,
  );
});

const pageModule = `export function activate() {
  const handler = async (request) => ({
    context: request.context,
    hasSecret: await request.secrets.has("oauthAccessToken"),
    hasSettings: typeof request.settings.get === "function",
    host: request.host.boundExtensionId,
  });
  return {
    onPageRequest: handler,
    onTabRequest: handler,
    onViewRequest: handler,
    onOpenLink(request) { request.host.opened(request.url); return true; },
  };
}`;

test("page and link handlers receive scoped backend services and declared origins", async () => {
  const { manager, extensionId } = await installAction({
    origins: ["https://example.test"],
    mainCode: pageModule,
  });
  const opened: string[] = [];
  const host = {
    forExtension(id: string) {
      return { boundExtensionId: id, opened: (url: string) => opened.push(url) };
    },
  };
  const context = { workspaceRoot: "/workspace", sessionKey: "session", branch: "feature" };
  const request = {
    extensionId,
    instanceId: "instance",
    method: "read",
    context,
    host,
  };
  for (const [kind, id] of [
    ["page", "overview"],
    ["tab", "notes"],
    ["view", "authorize"],
  ] as const) {
    const result = await manager.invokePageRequest({ ...request, kind, contributionId: id });
    assert.deepEqual(result, {
      context,
      hasSecret: false,
      hasSettings: true,
      host: extensionId,
    });
  }
  await assert.rejects(
    manager.invokePageRequest({ ...request, kind: "page", contributionId: "notes" }),
    /does not declare the page/,
  );
  assert.equal(
    await manager.openLink({
      extensionId,
      actionId: "notes",
      url: "https://other.test/item",
      host,
    }),
    false,
  );
  assert.equal(
    await manager.openLink({
      extensionId,
      actionId: "notes",
      url: "https://example.test/item",
      host,
    }),
    true,
  );
  assert.deepEqual(opened, ["https://example.test/item"]);
});

test("link handlers accept http://* and https://* scheme wildcards", async () => {
  const { manager, extensionId } = await installAction({
    origins: ["http://*", "https://*"],
    mainCode: pageModule,
  });
  const opened: string[] = [];
  const host = { forExtension: () => ({ opened: (url: string) => opened.push(url) }) };
  const open = (url: string) => manager.openLink({ extensionId, actionId: "notes", url, host });
  assert.equal(await open("http://127.0.0.1:3000/app"), true);
  assert.equal(await open("https://example.test/docs"), true);
  assert.equal(await open("file:///etc/passwd"), false);
  assert.deepEqual(opened, ["http://127.0.0.1:3000/app", "https://example.test/docs"]);
});
