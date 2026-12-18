import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import type { AutomationPageMethods } from "@spiritagent/automation/page-contract";

import { createHostExtensionManager } from "../extensions.js";
import { createExtensionWorkspace } from "../test-fixtures/prepared-extension.js";
import { installBuiltInExtension } from "./extensions.js";

const automation = "built-in/automation";
const github = "built-in/github";
const kind = "extension:built-in/github/activity";

test.each(["github", "automation"] as const)(
  "packaged GitHub trigger follows the optional Automation extension with %s started first",
  async (first) => {
    const { spiritDataDir } = await createExtensionWorkspace();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    onTestFinished(() => fetch.mockRestore());
    let locale = "en-US";
    const manager = createHostExtensionManager({
      spiritDataDir,
      locale: () => locale,
      stateStore: {
        loadSettings: async () => ({}),
        saveSettings: async () => {},
        loadSecret: async () => undefined,
        hasSecret: async () => false,
      },
    });
    onTestFinished(() => manager.deactivateAll());
    const host = {
      storage: { getDataDirectory: () => spiritDataDir },
      pages: { emit: vi.fn() },
      tabs: { open: vi.fn() },
    };
    const context = { sessionKey: "main", branch: "main", workspaceRoot: spiritDataDir };
    const start = async (name: "automation" | "github") => {
      const { id } = await installBuiltInExtension({ spiritDataDir, extensionId: name });
      await manager.refreshContributionPoints();
      await manager.dispatchEvent({ host, event: { type: "onStartup" }, targetExtensionIds: [id] });
    };
    function page<K extends keyof AutomationPageMethods>(
      method: K,
      params: AutomationPageMethods[K]["params"],
    ) {
      return manager.invokePageRequest({
        host,
        context,
        kind: "page",
        extensionId: automation,
        contributionId: "automations",
        instanceId: "tasks",
        method,
        params,
      }) as Promise<AutomationPageMethods[K]["result"]>;
    }
    const openPullRequest = async () => {
      host.tabs.open.mockClear();
      await manager.invokePageRequest({
        host,
        context,
        kind: "tab",
        extensionId: github,
        contributionId: "pull-requests",
        instanceId: "pr",
        method: "openLink",
        params: { url: "https://github.com/SpiritAgents/spirit/pull/1" },
      });
      assert.deepEqual(host.tabs.open.mock.calls[0]?.[0].initialParams, {
        owner: "SpiritAgents",
        repo: "spirit",
        number: 1,
      });
    };
    const trigger = async () => {
      const { triggers } = await page("snapshot", undefined);
      assert.deepEqual(
        triggers.map((item) => item.kind),
        [kind],
      );
      return triggers[0]!;
    };

    await start(first);
    if (first === "github") {
      await openPullRequest();
      await start("automation");
    } else {
      assert.deepEqual((await page("snapshot", undefined)).triggers, []);
      await start("github");
    }

    const initial = await trigger();
    assert.equal(initial.authorization?.configured, false);
    assert.equal(initial.icon.type, "image");
    assert.equal(initial.icon.monochrome, true);
    host.pages.emit.mockClear();
    await manager.setEnabled(automation, false);
    // Unbinding the optional provider must not ask a still-mounted page to reload a disabled backend.
    assert.equal(host.pages.emit.mock.calls.length, 0);
    assert.equal(await manager.resolveApi("automation.tasks", "^1.0.0", host), undefined);
    await openPullRequest();
    await manager.setEnabled(automation, true);
    assert.deepEqual(await trigger(), initial);

    const request = { kind, sessionId: "menu", path: ["SpiritAgents/spirit"], page: 1 };
    const english = await page("resolveMenu", request);
    assert.deepEqual(
      english.items.map((item) => item.id),
      ["pull_request_created", "issue_created"],
    );
    locale = "ar";
    await manager.refreshContributionPoints();
    assert.notEqual((await trigger()).description, initial.description);
    assert.notEqual((await page("resolveMenu", request)).items[0]?.label, english.items[0]?.label);

    await manager.setEnabled(github, false);
    assert.deepEqual((await page("snapshot", undefined)).triggers, []);
    await manager.setEnabled(github, true);
    await manager.dispatchEvent({
      host,
      event: { type: "onStartup" },
      targetExtensionIds: [github],
    });
    await trigger();
    assert.equal(fetch.mock.calls.length, 0);
  },
);
