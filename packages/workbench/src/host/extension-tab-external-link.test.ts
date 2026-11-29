import assert from "node:assert/strict";
import { test } from "vitest";
import { DesktopHostService } from "./service.js";

function fixture() {
  const opened: string[] = [];
  const tab = {
    kind: "extension",
    id: "tab",
    instanceId: "instance",
    extensionId: "personal/demo",
    contributionId: "notes",
  };
  const host = {
    ensureInitialized: async () => {},
    workspaceToolTabs: { getSnapshot: async () => ({ tabs: [tab] }) },
    requireExtensionTabContribution: async () => ({}),
    requireExtensionHostAdapter: () => ({
      forExtension: (extensionId: string, windowId: string) => {
        assert.equal(extensionId, tab.extensionId);
        assert.equal(windowId, "window");
        return {
          openExternal: async (url: string) => {
            opened.push(url);
          },
        };
      },
    }),
    runExtensionPageRequest: () =>
      assert.fail("Host external links must not enter the extension backend"),
    extensionManager: () =>
      assert.fail("Host external links must not activate an extension backend"),
  } as unknown as DesktopHostService;
  const request = {
    windowId: "window",
    extensionId: tab.extensionId,
    contributionId: tab.contributionId,
    instanceId: tab.instanceId,
    method: "host.openExternal",
    params: { url: "https://example.test/review" },
  };
  return { opened, host, request };
}

test("Tab external links use the Host opener rather than a vendor request handler", async () => {
  const { host, request, opened } = fixture();
  await DesktopHostService.prototype.invokeExtensionTabRequest.call(host, request);
  assert.deepEqual(opened, [request.params.url]);
});

test("Tab external links retain live identity and URL input validation", async () => {
  const { host, request, opened } = fixture();
  await assert.rejects(
    DesktopHostService.prototype.invokeExtensionTabRequest.call(host, {
      ...request,
      instanceId: "forged",
    }),
    /identity/,
  );
  await assert.rejects(
    DesktopHostService.prototype.invokeExtensionTabRequest.call(host, {
      ...request,
      params: { url: 12 },
    }),
    /URL/,
  );
  assert.deepEqual(opened, []);
});

test("openExtensionLink prefers exact-origin handlers over scheme wildcards and falls through on false", async () => {
  const calls: string[] = [];
  const extensions = [
    {
      id: "built-in/browser",
      enabled: true,
      manifest: {
        contributes: {
          desktop: {
            tabs: [{ id: "browser" }],
            linkHandlers: [{ id: "web", tab: "browser", origins: ["http://*", "https://*"] }],
          },
        },
      },
    },
    {
      id: "built-in/github",
      enabled: true,
      manifest: {
        contributes: {
          desktop: {
            tabs: [{ id: "pull-requests" }],
            linkHandlers: [
              { id: "pull-request", tab: "pull-requests", origins: ["https://github.com"] },
            ],
          },
        },
      },
    },
  ];
  const host = {
    ensureInitialized: async () => {},
    requireExtensionHostAdapter: () => ({
      forExtension: (extensionId: string) => ({ extensionId }),
    }),
    extensionManager: () => ({
      list: async () => extensions,
      openLink: async (req: { extensionId: string; url: string }) => {
        calls.push(`${req.extensionId}:${req.url}`);
        if (req.extensionId === "built-in/github") {
          return req.url.includes("/pull/");
        }
        return true;
      },
    }),
  } as unknown as DesktopHostService;

  assert.equal(
    await DesktopHostService.prototype.openExtensionLink.call(host, {
      windowId: "main",
      url: "https://github.com/SpiritAgents/spirit/pull/1",
    }),
    true,
  );
  assert.deepEqual(calls, ["built-in/github:https://github.com/SpiritAgents/spirit/pull/1"]);

  calls.length = 0;
  assert.equal(
    await DesktopHostService.prototype.openExtensionLink.call(host, {
      windowId: "main",
      url: "https://github.com/SpiritAgents/spirit",
    }),
    true,
  );
  assert.deepEqual(calls, [
    "built-in/github:https://github.com/SpiritAgents/spirit",
    "built-in/browser:https://github.com/SpiritAgents/spirit",
  ]);
});
