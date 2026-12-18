import assert from "node:assert/strict";
import { test } from "vitest";

import { setDesktopExtensionHostAdapter } from "@spiritagent/sessions/host/extension-host-adapter";

import { ExtensionUiTabsController } from "./service/extension-ui-tabs-controller.js";
import type { WorkbenchServiceContext } from "./service/service-context.js";

function createControllerFixture() {
  const opened: string[] = [];
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  const foreground = { id: "session-1", workspaceRoot: "/tmp/workspace" };
  const background = {
    id: "session-2",
    workspaceRoot: "/tmp/other",
    workspaceBinding: "project",
    scopedGit: { branch: "other" },
  };
  const tab = {
    kind: "extension" as const,
    id: "tab",
    instanceId: "instance",
    extensionId: "personal/demo",
    contributionId: "notes",
    channelId: "channel-1",
    scope: { kind: "window-shared" as const },
  };
  const ctx = {
    ensureInitialized: async () => {},
    requireState: () => ({
      workspaceRoot: "/tmp/workspace",
      git: { branch: "main" },
    }),
    activeBundle: () => foreground,
    sessionRegistry: {
      get: (id: string) => [foreground, background].find((bundle) => bundle.id === id),
    },
    extensions: {
      listInstalledExtensionsMetadata: async () => [
        {
          id: tab.extensionId,
          enabled: true,
          manifest: {
            contributes: {
              ui: {
                tabs: [{ id: tab.contributionId }],
              },
            },
          },
        },
      ],
      callDaemonExtensionRpc: async (method: string, params: unknown) => {
        rpcCalls.push({ method, params });
        if (method === "host.openExtensionLink") {
          return true;
        }
        if (
          method === "host.invokeExtensionPageRequest" &&
          (params as { method: string }).method === "notes.list"
        ) {
          return (params as { context: unknown }).context;
        }
        return assert.fail("Host external links must not enter the extension backend");
      },
    },
    runtime: {
      emitLiveSnapshotUpdate: () => {},
    },
  } as unknown as WorkbenchServiceContext;

  const controller = new ExtensionUiTabsController(ctx, {
    resolveExtensionUiAsset: async (request) =>
      request.kind === "page" &&
      request.extensionId === tab.extensionId &&
      request.id === "overview"
        ? { filePath: "/extensions/demo.html", extensionRoot: "/extensions" }
        : null,
    enableWebExtensionHostCapabilities: () => {},
  });
  (
    controller as unknown as {
      workspaceToolTabs: { getSnapshot: () => Promise<{ tabs: (typeof tab)[] }> };
    }
  ).workspaceToolTabs = {
    getSnapshot: async () => ({ tabs: [tab] }),
  };

  setDesktopExtensionHostAdapter({
    forExtension: (extensionId: string, windowId?: string) => {
      assert.equal(extensionId, tab.extensionId);
      assert.equal(windowId, "window");
      return {
        openExternal: async (url: string) => {
          opened.push(url);
        },
      } as never;
    },
  } as never);

  const request = {
    kind: "tab" as const,
    windowId: "window",
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    method: "host.openExternal",
    params: { url: "https://example.test/review" },
  };
  return { opened, rpcCalls, controller, request };
}

test("only a live tab with a valid URL can invoke the host opener", async () => {
  const { controller, request, opened } = createControllerFixture();
  try {
    await assert.rejects(
      controller.invokeExtensionPageRequest({
        ...request,
        instanceId: "forged",
      }),
      /identity/,
    );
    await assert.rejects(
      controller.invokeExtensionPageRequest({
        ...request,
        params: { url: 12 },
      }),
      /URL/,
    );
    assert.deepEqual(opened, []);
    await controller.invokeExtensionPageRequest(request);
    assert.deepEqual(opened, [request.params.url]);
  } finally {
    setDesktopExtensionHostAdapter(undefined);
  }
});

test("sidebar pages may open links only for a currently available contribution", async () => {
  const { controller, request, opened } = createControllerFixture();
  try {
    await assert.rejects(
      controller.invokeExtensionPageRequest({ ...request, kind: "page" }),
      /unavailable/,
    );
    await controller.invokeExtensionPageRequest({
      ...request,
      kind: "page",
      contributionId: "overview",
    });
    assert.deepEqual(opened, [request.params.url]);
  } finally {
    setDesktopExtensionHostAdapter(undefined);
  }
});

test("sidebar page RPC follows each Web viewer without changing the desktop foreground", async () => {
  const { controller, request } = createControllerFixture();
  try {
    const page = {
      ...request,
      kind: "page" as const,
      contributionId: "overview",
      method: "notes.list",
      params: { sessionId: "session-1" },
    };
    const view = (viewingSessionId: string) =>
      controller.invokeExtensionPageRequest({ ...page, windowId: "web", viewingSessionId });
    const first = { sessionKey: "session-1", workspaceRoot: "/tmp/workspace", branch: "main" };
    assert.deepEqual(await Promise.all([view("session-1"), view("session-2")]), [
      first,
      { sessionKey: "session-2", workspaceRoot: "/tmp/other", branch: "other" },
    ]);
    await assert.rejects(view("unloaded"), /session/);
    assert.deepEqual(await controller.invokeExtensionPageRequest(page), first);
  } finally {
    setDesktopExtensionHostAdapter(undefined);
  }
});

test("openExtensionLink delegates valid URLs to Daemon RPC host.openExtensionLink and rejects invalid URLs", async () => {
  const { controller, rpcCalls } = createControllerFixture();
  try {
    assert.equal(
      await controller.openExtensionLink({
        windowId: "main",
        url: "https://github.com/SpiritAgents/spirit/pull/1",
        sourceTabId: "tab-1",
      }),
      true,
    );
    assert.deepEqual(rpcCalls, [
      {
        method: "host.openExtensionLink",
        params: {
          url: "https://github.com/SpiritAgents/spirit/pull/1",
          sourceTabId: "tab-1",
          windowId: "main",
        },
      },
    ]);

    rpcCalls.length = 0;
    assert.equal(
      await controller.openExtensionLink({
        windowId: "main",
        url: "not a valid url",
      }),
      false,
    );
    assert.deepEqual(rpcCalls, []);
  } finally {
    setDesktopExtensionHostAdapter(undefined);
  }
});
