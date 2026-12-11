import assert from "node:assert/strict";
import { test } from "vitest";

import { setDesktopExtensionHostAdapter } from "@spiritagent/sessions/host/extension-host-adapter";

import { ExtensionUiTabsController } from "./service/extension-ui-tabs-controller.js";
import type { WorkbenchServiceContext } from "./service/service-context.js";

function createControllerFixture() {
  const opened: string[] = [];
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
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
    activeBundle: () => ({ id: "session-1" }),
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
        return assert.fail("Host external links must not enter the extension backend");
      },
    },
    runtime: {
      emitLiveSnapshotUpdate: () => {},
    },
  } as unknown as WorkbenchServiceContext;

  const controller = new ExtensionUiTabsController(ctx, {
    resolveExtensionViewFile: async () => null,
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
    windowId: "window",
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    method: "host.openExternal",
    params: { url: "https://example.test/review" },
  };
  return { opened, rpcCalls, controller, request };
}

test("Tab external links use the Host opener rather than a vendor request handler", async () => {
  const { controller, request, opened } = createControllerFixture();
  try {
    await controller.invokeExtensionTabRequest(request);
    assert.deepEqual(opened, [request.params.url]);
  } finally {
    setDesktopExtensionHostAdapter(undefined);
  }
});

test("Tab external links retain live identity and URL input validation", async () => {
  const { controller, request, opened } = createControllerFixture();
  try {
    await assert.rejects(
      controller.invokeExtensionTabRequest({
        ...request,
        instanceId: "forged",
      }),
      /identity/,
    );
    await assert.rejects(
      controller.invokeExtensionTabRequest({
        ...request,
        params: { url: 12 },
      }),
      /URL/,
    );
    assert.deepEqual(opened, []);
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
