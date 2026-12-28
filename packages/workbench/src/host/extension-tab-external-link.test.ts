import assert from "node:assert/strict";
import { test } from "vitest";

import { setDesktopExtensionHostAdapter } from "@spiritagent/sessions/host/extension-host-adapter";

import { ExtensionUiTabsController } from "./service/extension-ui-tabs-controller.js";
import type { WorkbenchServiceContext } from "./service/service-context.js";

function createControllerFixture() {
  const opened: string[] = [];
  /** Sessions shown by browser pages. */
  const pages = new Map([
    ["page-1", "session-1"],
    ["page-2", "session-2"],
    ["page-3", "unloaded"],
  ]);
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
      config: {},
    }),
    activeBundle: () => foreground,
    sessionRegistry: {
      activeSessionId: () => foreground.id,
      get: (id: string) => [foreground, background].find((bundle) => bundle.id === id),
    },
    pages: { sessionIdForWindow: (windowId: string) => pages.get(windowId) },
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

test("sidebar page RPC follows each browser page without changing the desktop foreground", async () => {
  const { controller, request } = createControllerFixture();
  try {
    const page = {
      ...request,
      kind: "page" as const,
      contributionId: "overview",
      method: "notes.list",
      params: { sessionId: "session-1" },
    };
    const view = (windowId: string) => controller.invokeExtensionPageRequest({ ...page, windowId });
    const first = { sessionKey: "session-1", workspaceRoot: "/tmp/workspace", branch: "main" };
    assert.deepEqual(await Promise.all([view("page-1"), view("page-2")]), [
      first,
      { sessionKey: "session-2", workspaceRoot: "/tmp/other", branch: "other" },
    ]);
    await assert.rejects(view("page-3"), /session/i);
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

test("validates tab and page contributions against in-memory extensionsList without disk scan or extra asset RPC", async () => {
  let diskScans = 0;
  let assetRpcs = 0;
  let enabled = true;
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
      extensionsList: [
        {
          id: "personal/demo",
          displayName: "Demo",
          version: "1.0.0",
          enabled,
          supportedHosts: ["desktop"],
          requestedCapabilities: ["webViews"],
          desktopTabs: [
            {
              id: "notes",
              name: "Notes",
              path: "notes.html",
              icon: { type: "spirit", name: "file" },
              defaultScope: "window-shared",
            },
          ],
          desktopPages: [
            {
              id: "overview",
              name: "Overview",
              path: "overview.html",
              icon: { type: "spirit", name: "file" },
            },
          ],
        },
      ],
    }),
    activeBundle: () => ({ id: "session-1", workspaceRoot: "/tmp/workspace" }),
    sessionRegistry: { get: () => undefined },
    pages: { sessionIdForWindow: () => undefined },
    extensions: {
      listInstalledExtensionsMetadata: async () => {
        diskScans += 1;
        return [];
      },
      callDaemonExtensionRpc: async () => ({ ok: true }),
    },
    runtime: { emitLiveSnapshotUpdate: () => {} },
  } as unknown as WorkbenchServiceContext;

  const controller = new ExtensionUiTabsController(ctx, {
    resolveExtensionUiAsset: async () => {
      assetRpcs += 1;
      return null;
    },
    enableWebExtensionHostCapabilities: () => {},
  });
  (
    controller as unknown as {
      workspaceToolTabs: { getSnapshot: () => Promise<{ tabs: (typeof tab)[] }> };
    }
  ).workspaceToolTabs = {
    getSnapshot: async () => ({ tabs: [tab] }),
  };

  try {
    await controller.invokeExtensionPageRequest({
      kind: "tab",
      windowId: "window",
      extensionId: "personal/demo",
      contributionId: "notes",
      instanceId: "instance",
      method: "notes.list",
    });
    await controller.invokeExtensionPageRequest({
      kind: "page",
      windowId: "window",
      extensionId: "personal/demo",
      contributionId: "overview",
      instanceId: "page-1",
      method: "overview.load",
    });
    const owner = await controller.resolveExtensionWebViewOwner({
      extensionId: "personal/demo",
      instanceId: "instance",
      windowId: "window",
    });
    assert.deepEqual([...(owner?.capabilities ?? [])], ["webViews"]);
    assert.equal(diskScans, 0);
    assert.equal(assetRpcs, 0);

    // Disabling the extension in extensionsList immediately blocks tab and page requests.
    enabled = false;
    await assert.rejects(
      controller.invokeExtensionPageRequest({
        kind: "tab",
        windowId: "window",
        extensionId: "personal/demo",
        contributionId: "notes",
        instanceId: "instance",
        method: "notes.list",
      }),
      /Unknown or disabled/,
    );
    await assert.rejects(
      controller.invokeExtensionPageRequest({
        kind: "page",
        windowId: "window",
        extensionId: "personal/demo",
        contributionId: "overview",
        instanceId: "page-1",
        method: "overview.load",
      }),
      /unavailable/,
    );
    assert.equal(diskScans, 0);
    assert.equal(assetRpcs, 0);
  } finally {
    controller.shutdown();
  }
});
