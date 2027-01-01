import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import type { DesktopWorkspaceExtensionToolTab } from "@spiritagent/api/types";
import { WorkspaceToolTabsStore } from "./workspace-tool-tabs-store.js";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "spirit-workspace-tabs-"));
  return { directory, filePath: join(directory, "workspace-tool-tabs.json") };
}

function extensionTab(
  scope: DesktopWorkspaceExtensionToolTab["scope"] = { kind: "window-shared" },
) {
  return {
    id: "instance-1",
    kind: "extension",
    extensionId: "personal/demo",
    contributionId: "notes",
    instanceId: "instance-1",
    channelId: "channel-1",
    scope,
    initialParams: { text: "restored" },
    tabTitle: "runtime title",
    tabDirty: true,
  } satisfies DesktopWorkspaceExtensionToolTab;
}

test("restores built-in tabs and recovers selection when migrating a browser tab", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const initial = await store.getSnapshot("main");
    assert.deepEqual(initial.tabs, []);
    assert.equal(initial.activeTabId, "");

    const files = {
      id: "files-initial",
      kind: "built-in" as const,
      builtInKind: "files" as const,
      filesWorkspacePath: "README.md",
      tabTitle: "README.md",
    };
    await store.setSnapshot({
      windowId: "main",
      expectedRevision: initial.revision,
      tabs: [files],
      activeTabId: files.id,
    });

    const restored = new WorkspaceToolTabsStore(filePath);
    const snapshot = await restored.getSnapshot("main");
    assert.equal(snapshot.activeTabId, files.id);
    assert.deepEqual(snapshot.tabs[0], {
      id: files.id,
      kind: "built-in",
      builtInKind: "files",
      filesWorkspacePath: "README.md",
    });

    await writeFile(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        windows: {
          main: {
            tabs: [
              files,
              { id: "browser", kind: "built-in", builtInKind: "browser" },
              { id: "unsupported", kind: "built-in", builtInKind: "unsupported-kind" },
            ],
            activeTabId: "unsupported",
          },
        },
      }),
      "utf8",
    );
    const recovered = await new WorkspaceToolTabsStore(filePath).getSnapshot("main");
    assert.deepEqual(recovered.tabs, snapshot.tabs);
    assert.equal(recovered.activeTabId, files.id);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("store waits for contexts before pruning extension tabs and omits runtime chrome", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const workspaceTab = extensionTab({ kind: "workspace", workspaceRoot: "/repo" });
    await store.setSnapshot({
      windowId: "main",
      expectedRevision: 0,
      tabs: [workspaceTab],
      activeTabId: workspaceTab.id,
    });
    const beforeReady = await store.getSnapshot("main");
    assert.equal(beforeReady.restoreReady, false);
    assert.equal(beforeReady.tabs.length, 1);

    await store.markRestoreReady({
      workspaceRoots: new Set(["/repo"]),
      sessionKeys: new Set(),
      extensions: [
        {
          id: "personal/demo",
          displayName: "Demo",
          version: "1.0.0",
          enabled: true,
          supportedHosts: ["desktop"],
          desktopTabs: [
            {
              id: "notes",
              name: "Notes",
              path: "notes.html",
              icon: { type: "spirit", name: "globe" },
              defaultScope: "workspace",
            },
          ],
        },
      ],
    });
    const ready = await store.getSnapshot("main");
    assert.equal(ready.restoreReady, true);
    assert.equal(ready.tabs[0]?.tabTitle, "runtime title");
    const restored = await new WorkspaceToolTabsStore(filePath).getSnapshot("main");
    assert.equal(
      restored.tabs[0]?.kind === "extension" && restored.tabs[0].channelId.length > 0,
      true,
    );
    assert.notEqual((restored.tabs[0] as DesktopWorkspaceExtensionToolTab).channelId, "channel-1");
    const { channelId: _channelId, ...restoredTab } = restored
      .tabs[0] as DesktopWorkspaceExtensionToolTab;
    assert.deepEqual(restoredTab, {
      id: "instance-1",
      kind: "extension",
      extensionId: "personal/demo",
      contributionId: "notes",
      instanceId: "instance-1",
      scope: { kind: "workspace", workspaceRoot: "/repo" },
      initialParams: { text: "restored" },
    });
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(persisted.windows.main.tabs[0].tabTitle, undefined);
    assert.equal(persisted.windows.main.tabs[0].tabDirty, undefined);

    await store.markRestoreReady({
      workspaceRoots: new Set(),
      sessionKeys: new Set(),
      extensions: [],
    });
    assert.equal((await store.getSnapshot("main")).tabs.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("store keeps session-scoped tabs of known sessions and reconciles disabled extensions", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const tab = extensionTab({
      kind: "session",
      sessionKey: "55555555-5555-4555-8555-555555555555",
    });
    await store.setSnapshot({
      windowId: "main",
      expectedRevision: 0,
      tabs: [tab],
      activeTabId: tab.id,
    });
    await store.markRestoreReady({
      workspaceRoots: new Set(),
      sessionKeys: new Set(["55555555-5555-4555-8555-555555555555"]),
      extensions: [
        {
          id: "personal/demo",
          displayName: "Demo",
          version: "1.0.0",
          enabled: true,
          supportedHosts: ["desktop"],
          desktopTabs: [
            {
              id: "notes",
              name: "Notes",
              path: "notes.html",
              icon: { type: "spirit", name: "globe" },
              defaultScope: "session",
            },
          ],
        },
      ],
    });
    const kept = await store.getSnapshot("main");
    assert.deepEqual(kept.tabs[0]?.kind === "extension" && kept.tabs[0].scope, {
      kind: "session",
      sessionKey: "55555555-5555-4555-8555-555555555555",
    });

    await store.reconcileExtensions([]);
    assert.deepEqual((await store.getSnapshot("main")).tabs, []);
    const restored = await new WorkspaceToolTabsStore(filePath).getSnapshot("main");
    assert.deepEqual(restored.tabs, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("openExtensionTab with reuse vacant stays strictly window-scoped and never overwrites titled tabs", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const windowBVacant = await store.openExtensionTab({
      windowId: "window-b",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      reuse: "new",
    });
    const windowAOccupied = await store.openExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      initialParams: { url: "https://example.com/a" },
      reuse: "new",
    });
    await store.updateExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      instanceId: windowAOccupied.instanceId,
      patch: { title: "Example A" },
    });

    // Window A has no vacant tab; window B's vacant tab must not be stolen and window A's occupied tab must not be overwritten.
    const openedInA = await store.openExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      initialParams: { url: "https://example.com/b" },
      reuse: "vacant",
    });
    assert.notEqual(openedInA.instanceId, windowAOccupied.instanceId);
    assert.notEqual(openedInA.instanceId, windowBVacant.instanceId);

    // Window B's own untitled tab IS reused when opening in window B.
    const reusedInB = await store.openExtensionTab({
      windowId: "window-b",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      initialParams: { url: "https://example.com/c" },
      reuse: "vacant",
    });
    assert.equal(reusedInB.instanceId, windowBVacant.instanceId);

    // preferInstanceId targets that exact tab in the same window even when titled.
    const focusedOccupied = await store.openExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      preferInstanceId: windowAOccupied.instanceId,
      initialParams: { url: "https://example.com/a2" },
      reuse: "vacant",
    });
    assert.equal(focusedOccupied.instanceId, windowAOccupied.instanceId);

    // Restored tabs (which have initialParams but no runtime tabTitle) are NOT vacant.
    const restoredStore = new WorkspaceToolTabsStore(filePath);
    const openedAfterRestart = await restoredStore.openExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      initialParams: { url: "https://example.com/d" },
      reuse: "vacant",
    });
    assert.notEqual(openedAfterRestart.instanceId, windowAOccupied.instanceId);
    assert.notEqual(openedAfterRestart.instanceId, openedInA.instanceId);

    // Updating params persists new URL without bumping navigationRevision; params: null makes the tab vacant again.
    const beforeNavRev = openedAfterRestart.navigationRevision;
    const updatedParams = await restoredStore.updateExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      instanceId: openedAfterRestart.instanceId,
      patch: { title: "Page D2", params: { url: "https://example.com/d2" } },
    });
    assert.deepEqual(updatedParams.initialParams, { url: "https://example.com/d2" });
    assert.equal(updatedParams.navigationRevision, beforeNavRev);
    const reloaded = await new WorkspaceToolTabsStore(filePath).getSnapshot("window-a");
    const reloadedTab = reloaded.tabs.find((t) => t.id === openedAfterRestart.instanceId);
    assert.deepEqual(reloadedTab?.kind === "extension" ? reloadedTab.initialParams : undefined, {
      url: "https://example.com/d2",
    });

    await restoredStore.updateExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      instanceId: openedAfterRestart.instanceId,
      patch: { title: "", params: null },
    });
    const reusedCleared = await restoredStore.openExtensionTab({
      windowId: "window-a",
      extensionId: "built-in/browser",
      contributionId: "browser",
      scope: { kind: "window-shared" },
      initialParams: { url: "https://example.com/e" },
      reuse: "vacant",
    });
    assert.equal(reusedCleared.instanceId, openedAfterRestart.instanceId);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("renderer writes must build on the current revision across host and renderer changes", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const initial = await store.getSnapshot("main");
    const files = {
      id: "files-1",
      kind: "built-in" as const,
      builtInKind: "files" as const,
    };

    const first = await store.setSnapshot({
      windowId: "main",
      expectedRevision: initial.revision,
      tabs: [{ ...files, filesWorkspacePath: "src/first.ts" }],
      activeTabId: files.id,
    });
    const queued = await store.setSnapshot({
      windowId: "main",
      expectedRevision: first.revision,
      tabs: [{ ...files, filesWorkspacePath: "src/queued.ts" }],
      activeTabId: files.id,
    });
    assert.equal(queued.revision, first.revision + 1);
    assert.equal(
      queued.tabs[0]?.kind === "built-in" && queued.tabs[0].filesWorkspacePath,
      "src/queued.ts",
    );

    const opened = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "window-shared" },
      reuse: "new",
    });
    const emitted: unknown[] = [];
    const unsubscribe = store.subscribe((_windowId, snapshot) => emitted.push(snapshot));
    const stale = await store.setSnapshot({
      windowId: "main",
      expectedRevision: queued.revision,
      tabs: queued.tabs,
      activeTabId: queued.activeTabId,
    });
    unsubscribe();

    assert.equal(stale.activeTabId, opened.instanceId);
    assert.equal(
      stale.tabs.some((tab) => tab.kind === "extension" && tab.id === opened.instanceId),
      true,
    );
    assert.deepEqual(emitted, [stale]);
    const persisted = JSON.parse(await readFile(filePath, "utf8")) as {
      windows: { main: { tabs: Array<{ id: string }> } };
    };
    assert.equal(
      persisted.windows.main.tabs.some((tab) => tab.id === opened.instanceId),
      true,
    );

    const closed = await store.closeExtensionTab({
      windowId: "main",
      extensionId: opened.extensionId,
      instanceId: opened.instanceId,
    });
    const edited = await store.setSnapshot({
      windowId: "main",
      expectedRevision: closed.revision,
      tabs: [{ ...files, filesWorkspacePath: "src/edited.ts" }],
      activeTabId: files.id,
    });
    const delayed = await store.setSnapshot({
      windowId: "main",
      expectedRevision: stale.revision,
      tabs: stale.tabs,
      activeTabId: stale.activeTabId,
    });
    assert.deepEqual(delayed, edited);
    const restored = await new WorkspaceToolTabsStore(filePath).getSnapshot("main");
    assert.deepEqual(restored.tabs, edited.tabs);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("extension open reuse, chrome updates, ownership checks, and close share one store", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const first = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "workspace", workspaceRoot: "/repo" },
      initialParams: { value: 1 },
      icon: { type: "spirit", name: "globe" },
      reuse: "new",
    });
    const second = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "workspace", workspaceRoot: "/repo" },
      reuse: "new",
    });
    assert.notEqual(first.instanceId, second.instanceId);
    assert.equal(first.tabTitle, undefined);
    assert.equal(second.tabTitle, undefined);

    const reused = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "workspace", workspaceRoot: "/repo" },
      reuse: "context",
    });
    assert.equal(reused.instanceId, second.instanceId);
    assert.equal(reused.initialParams, undefined);
    assert.equal((await store.getSnapshot("main")).activeTabId, second.instanceId);

    await store.updateExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      instanceId: first.instanceId,
      patch: { title: "Changed", dirty: true },
    });
    const updated = await store.getSnapshot("main");
    assert.equal(updated.tabs.find((tab) => tab.id === first.instanceId)?.tabTitle, "Changed");
    assert.equal(updated.tabs.find((tab) => tab.id === first.instanceId)?.tabDirty, true);
    await assert.rejects(
      store.closeExtensionTab({
        windowId: "main",
        extensionId: "personal/other",
        instanceId: first.instanceId,
      }),
      /not owned/,
    );
    await store.closeExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      instanceId: first.instanceId,
    });
    const closed = await store.getSnapshot("main");
    assert.equal(
      closed.tabs.some((tab) => tab.id === first.instanceId),
      false,
    );
    assert.equal(
      closed.tabs.some((tab) => tab.id === second.instanceId),
      true,
    );
    const restored = await new WorkspaceToolTabsStore(filePath).getSnapshot("main");
    assert.equal(restored.tabs.filter((tab) => tab.kind === "extension").length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("context navigation prefers the source, then active tab, and persists undelivered targets", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const base = {
      windowId: "window",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "window-shared" as const },
    };
    const first = await store.openExtensionTab({ ...base, reuse: "new" });
    const second = await store.openExtensionTab({ ...base, reuse: "new" });
    const active = await store.openExtensionTab({
      ...base,
      reuse: "context",
      initialParams: { target: 1 },
    });
    assert.equal(active.id, second.id);
    const source = await store.openExtensionTab({
      ...base,
      reuse: "context",
      preferInstanceId: first.instanceId,
      initialParams: { target: 2 },
    });
    assert.equal(source.id, first.id);
    assert.deepEqual(source.initialParams, { target: 2 });
    assert.equal(source.navigationRevision, 1);
    const next = await store.openExtensionTab({
      ...base,
      reuse: "context",
      initialParams: { target: 2 },
    });
    assert.equal(next.id, first.id);
    assert.equal(next.navigationRevision, 2);
    const restarted = new WorkspaceToolTabsStore(filePath);
    const restored = (await restarted.getSnapshot("window")).tabs.find(
      (tab) => tab.id === first.id,
    ) as DesktopWorkspaceExtensionToolTab;
    assert.deepEqual(restored.initialParams, { target: 2 });
    assert.equal(restored.navigationRevision, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("store opens extension tabs in the background and lists them across windows", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const reveals: boolean[] = [];
    const unsubscribe = store.subscribe((_windowId, snapshot) =>
      reveals.push(snapshot.reveal === true),
    );
    const visible = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "window-shared" },
      reuse: "new",
    });
    const background = await store.openExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      contributionId: "notes",
      scope: { kind: "window-shared" },
      reuse: "new",
      activate: false,
      initialParams: { url: "https://example.com/" },
    });
    await store.openExtensionTab({
      windowId: "second",
      extensionId: "personal/other",
      contributionId: "notes",
      scope: { kind: "window-shared" },
      reuse: "new",
    });
    assert.equal((await store.getSnapshot("main")).activeTabId, visible.id);
    await store.focusExtensionTab({
      windowId: "main",
      extensionId: "personal/demo",
      instanceId: visible.instanceId,
    });
    unsubscribe();
    // Selecting opens and focus reveal the panel, even for the tab already selected.
    assert.deepEqual(reveals, [true, false, true, true]);
    assert.equal((await store.getSnapshot("main")).reveal, undefined);

    const listed = await store.listExtensionTabs({
      extensionId: "personal/demo",
      windowIds: ["main", "second"],
    });
    assert.deepEqual(
      listed.map((tab) => [tab.instanceId, tab.windowId, tab.active]),
      [
        [visible.instanceId, "main", true],
        [background.instanceId, "main", false],
      ],
    );
    assert.deepEqual(
      await store.listExtensionTabs({ extensionId: "personal/demo", windowIds: ["second"] }),
      [],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reconcileExtensions persists once across multiple changed windows and isolates listener snapshots", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    for (const windowId of ["win-1", "win-2", "win-3"]) {
      await store.openExtensionTab({
        windowId,
        extensionId: "personal/demo",
        contributionId: "notes",
        scope: { kind: "window-shared" },
        reuse: "new",
      });
    }
    await store.markRestoreReady({
      workspaceRoots: new Set(),
      sessionKeys: new Set(),
      extensions: [
        {
          id: "personal/demo",
          displayName: "Demo",
          version: "1.0.0",
          enabled: true,
          supportedHosts: ["desktop"],
          desktopTabs: [
            {
              id: "notes",
              name: "Notes",
              path: "notes.html",
              icon: { type: "spirit", name: "globe" },
              defaultScope: "window-shared",
            },
          ],
        },
      ],
    });

    let persistCalls = 0;
    const originalPersist = (store as unknown as { persist(): Promise<void> }).persist.bind(store);
    (store as unknown as { persist(): Promise<void> }).persist = async () => {
      persistCalls += 1;
      await originalPersist();
    };

    const listener1Snapshots: Array<{ windowId: string; tabCount: number }> = [];
    const listener2Snapshots: Array<{ windowId: string; tabCount: number }> = [];
    const lateSubscriberSnapshots: Array<{ windowId: string; tabCount: number }> = [];
    store.subscribe((windowId, snapshot) => {
      listener1Snapshots.push({ windowId, tabCount: snapshot.tabs.length });
      snapshot.tabs.push({ kind: "built-in", id: "mutated", builtInKind: "files" } as never);
    });
    store.subscribe((windowId, snapshot) => {
      listener2Snapshots.push({ windowId, tabCount: snapshot.tabs.length });
      snapshot.tabs.push({ kind: "built-in", id: "mutated-2", builtInKind: "files" } as never);
      if (windowId === "win-1") {
        store.subscribe((lateWindowId, lateSnapshot) => {
          lateSubscriberSnapshots.push({
            windowId: lateWindowId,
            tabCount: lateSnapshot.tabs.length,
          });
        });
      }
    });

    await store.reconcileExtensions([]);
    assert.equal(persistCalls, 1);
    assert.deepEqual(listener1Snapshots, [
      { windowId: "win-1", tabCount: 0 },
      { windowId: "win-2", tabCount: 0 },
      { windowId: "win-3", tabCount: 0 },
    ]);
    // Listener 2 must not observe listener 1's mutation.
    assert.deepEqual(listener2Snapshots, listener1Snapshots);
    // Late subscriber added during win-1 emission must not receive win-1's mutated snapshot.
    assert.deepEqual(lateSubscriberSnapshots, [
      { windowId: "win-2", tabCount: 0 },
      { windowId: "win-3", tabCount: 0 },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("keeps the windows changed last and forgets untouched ones", async () => {
  const { directory, filePath } = await fixture();
  try {
    const store = new WorkspaceToolTabsStore(filePath);
    const change = async (windowId: string) => {
      const { revision, tabs } = await store.getSnapshot(windowId);
      const tab = { id: `files-${tabs.length}`, kind: "built-in", builtInKind: "files" } as const;
      await store.setSnapshot({
        windowId,
        expectedRevision: revision,
        tabs: [...tabs, tab],
        activeTabId: tab.id,
      });
    };
    await store.getSnapshot("untouched");
    for (let index = 0; index < 64; index += 1) await change(`window-${index}`);
    await change("window-0");
    await change("latest");

    const { windows } = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(Object.keys(windows).length, 64);
    assert.ok(windows.latest && windows["window-0"] && windows["window-2"]);
    assert.equal(windows["window-1"], undefined);
    assert.equal(windows.untouched, undefined);
    assert.equal((await store.getSnapshot("window-1")).tabs.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
