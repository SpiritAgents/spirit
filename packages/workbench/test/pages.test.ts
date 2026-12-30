import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { onTestFinished, test, vi } from "vitest";

import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";
import { loadConfig } from "@spiritagent/sessions/host/storage";

import {
  startDaemonHost,
  type DaemonHostHarness,
  type DaemonHostHarnessOptions,
  type TestPage,
} from "./daemon-host-harness.js";

async function startHost(options?: DaemonHostHarnessOptions): Promise<DaemonHostHarness> {
  const host = await startDaemonHost(options);
  onTestFinished(() => host.close());
  return host;
}

const shown = (snapshot: DesktopSnapshot | undefined) => snapshot?.activeSession?.sessionId;
const texts = (snapshot: DesktopSnapshot | undefined) =>
  snapshot?.conversation.messages.map(({ content }) => content);

async function connected(host: DaemonHostHarness): Promise<TestPage> {
  const page = host.page();
  await page.bootstrap();
  onTestFinished(await page.connect());
  return page;
}

function initRepository(directory: string, ...branches: string[]): void {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], {
      cwd: directory,
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "init");
  for (const branch of branches) git("branch", branch);
}

/** A thread with one finished turn that no page shows. */
async function storedThread(host: DaemonHostHarness, text: string): Promise<string> {
  const page = host.page();
  const sessionId = shown(await page.bootstrap())!;
  await page.invoke("submitUserTurn", { text });
  await host.settle(sessionId);
  return sessionId;
}

test("each page starts with its own thread and only its own moves change it", async () => {
  const host = await startHost();
  const pages = await Promise.all([connected(host), connected(host), connected(host)]);
  const drafts = pages.map((page) => page.state.view.sessionId);
  assert.equal(new Set([...drafts, shown(host.snapshot)]).size, 4);

  const thread = await storedThread(host, "Hello");
  const [mover, ...others] = pages;
  await mover!.open(thread);
  assert.deepEqual(texts(mover!.frames.at(-1)?.snapshot), ["Hello", "ok"]);
  const reset = shown(await mover!.invoke("resetSession"));
  assert.ok(!drafts.includes(reset!) && reset !== thread);

  for (const [index, page] of others.entries()) {
    assert.equal(shown(await page.poll()), drafts[index + 1]);
    assert.ok(page.frames.every(({ snapshot }) => shown(snapshot) === drafts[index + 1]));
  }
  assert.equal(shown(await host.service.poll()), shown(host.snapshot));
});

test("a turn reaches every page on its thread and no other page", async () => {
  let finish!: () => void;
  const reply = new Promise<void>((resolve) => (finish = resolve));
  const host = await startHost({
    model: async () => {
      await reply;
      return { text: "Done" };
    },
  });
  const [sender, reader, other] = await Promise.all([
    connected(host),
    connected(host),
    connected(host),
  ]);
  const thread = sender.state.view.sessionId;
  await reader.open(thread);
  await sender.invoke("submitUserTurn", { text: "Work" });
  await vi.waitFor(() => {
    assert.deepEqual(texts(reader.frames.at(-1)?.snapshot)?.[0], "Work");
    assert.equal(reader.frames.at(-1)?.snapshot.conversation.isBusy, true);
  });
  finish();
  await host.settle(thread);
  await vi.waitFor(() => {
    assert.deepEqual(texts(reader.frames.at(-1)?.snapshot), ["Work", "Done"]);
    assert.equal(reader.frames.at(-1)?.snapshot.conversation.isBusy, false);
  });
  assert.ok(other.frames.every(({ snapshot }) => texts(snapshot)?.length === 0));
});

test("pages in different projects keep their own workspace, files and default for new threads", async () => {
  const host = await startHost();
  const root = path.join(host.root, "second");
  mkdirSync(root);
  writeFileSync(path.join(root, "second.txt"), "second");
  writeFileSync(path.join(host.workspaceRoot, "first.txt"), "first");
  const [first, second] = await Promise.all([connected(host), connected(host)]);
  await second.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });

  const files = async (page: TestPage) => {
    const { entries } = await page.invoke<{ entries: { name: string }[] }>(
      "listWorkspaceExplorerChildren",
      { relativePath: "" },
    );
    return entries.map(({ name }) => name).filter((name) => name.endsWith(".txt"));
  };
  assert.deepEqual([await files(first), await files(second)], [["first.txt"], ["second.txt"]]);
  for (const [page, expected] of [
    [first, host.workspaceRoot],
    [second, root],
  ] as const) {
    assert.equal((await page.poll()).workspaceRoot, expected);
    assert.equal((await page.invoke("resetSession")).workspaceRoot, expected);
    await vi.waitFor(() => assert.equal(page.frames.at(-1)?.snapshot.workspaceRoot, expected));
  }
  // The project chosen last is where the next page starts, also after a restart.
  assert.equal((await host.page().bootstrap()).workspaceRoot, root);
  assert.equal((await loadConfig()).lastProjectWorkspaceRoot, root);
  assert.equal((await host.service.poll()).workspaceRoot, host.workspaceRoot);
});

test("a thread deleted on one page gives way to an empty thread on the pages showing it", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Delete me");
  const [deleting, viewing, elsewhere] = await Promise.all([
    connected(host),
    connected(host),
    connected(host),
  ]);
  await viewing.open(thread);
  const kept = elsewhere.state.view.sessionId;
  await deleting.invoke("deleteSession", { sessionId: thread });

  await vi.waitFor(() => {
    const frame = viewing.frames.at(-1)!;
    assert.notEqual(shown(frame.snapshot), thread);
    assert.equal(frame.view.sessionId, shown(frame.snapshot));
    assert.deepEqual(texts(frame.snapshot), []);
  });
  assert.equal(shown(await viewing.poll()), viewing.frames.at(-1)?.view.sessionId);
  assert.equal(shown(await elsewhere.poll()), kept);
});

test("a deleted thread does not come back through the panes of a page", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Delete me");
  const [single, split] = [await connected(host), host.page()];
  await single.open(thread);
  await single.invoke("setVisiblePaneSessions", { request: { sessionIds: [thread] } });
  await split.bootstrap();
  const own = split.state.view.sessionId;
  await split.invoke("setVisiblePaneSessions", { request: { sessionIds: [own, thread] } });
  await host.service.deleteSession(thread);

  await assert.rejects(single.invoke("submitUserTurn", { text: "Too late" }), /not found/i);
  assert.notEqual(shown(await single.poll()), thread);
  assert.ok(!single.state.view.paneSessionIds.includes(thread));
  await split.poll();
  assert.deepEqual(split.state.view, { sessionId: own, paneSessionIds: [own] });
  assert.equal(host.bundle(thread), undefined);
});

test("every thread a page shows stays loaded, however many pages there are", async () => {
  const host = await startHost();
  const pages = await Promise.all(Array.from({ length: 20 }, () => connected(host)));
  const drafts = pages.map((page) => page.state.view.sessionId);
  await storedThread(host, "One more");
  assert.ok(drafts.every((sessionId) => host.bundle(sessionId)));
});

test("split panes and the active mark in the thread list belong to one page", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Shared");
  const [split, single] = await Promise.all([connected(host), connected(host)]);
  await split.open(thread);
  await single.open(thread);
  const { sessionId: pane } = await split.invoke<{ sessionId: string }>("beginSplitPaneSession", {
    request: { paneId: "right" },
  });
  const both = await split.invoke("syncSplitPaneSessions", {
    request: { sessionIds: [thread, pane], focusSessionId: pane },
  });
  assert.equal(shown(both), pane);
  assert.deepEqual(Object.keys(both.paneSessions ?? {}), [thread]);
  assert.equal(shown(await single.poll()), thread);
  assert.equal((await single.poll()).paneSessions, undefined);

  const active = async (page: TestPage) =>
    (await page.invoke<SessionListItem[]>("listSessions"))
      .filter(({ isActive }) => isActive)
      .map(({ sessionId }) => sessionId);
  assert.deepEqual([await active(split), await active(single)], [[], [thread]]);

  const closed = await split.invoke("closeSplitPaneSession", { request: { sessionId: pane } });
  assert.equal(shown(closed), thread);
  assert.equal(host.bundle(pane), undefined);
});

test("a model chosen on one page does not reach threads other pages have open", async () => {
  const host = await startHost();
  const [chooser, other] = await Promise.all([connected(host), connected(host)]);
  const modelRef = { providerId: "fixture", name: "next-model" };
  await chooser.invoke("switchPaneModel", {
    request: { sessionId: chooser.state.view.sessionId, modelRef },
  });
  assert.deepEqual((await chooser.poll()).config.activeModel, modelRef);
  assert.equal((await other.poll()).config.activeModel.name, "fixture-model");
  assert.equal((await other.invoke("resetSession")).config.activeModel.name, "fixture-model");
  assert.deepEqual((await host.page().bootstrap()).config.activeModel, modelRef);
});

test("the first turn of a page's thread runs its SessionStart hooks first, and only once", async () => {
  const host = await startHost();
  const page = await connected(host);
  const { sessionId } = page.state.view;
  const since = host.rpcCalls.length;
  for (const text of ["First", "Second"]) {
    await page.invoke("submitUserTurn", { text });
    await host.settle(sessionId);
  }
  const calls = host.rpcCalls
    .slice(since)
    .filter(({ params }) => (params as { sessionId?: string })?.sessionId === sessionId)
    .map(({ method }) => method)
    .filter((method) => /runSessionStart|submitUserTurn/.test(method));
  assert.deepEqual(calls, [
    "session.runSessionStart",
    "session.submitUserTurn",
    "session.submitUserTurn",
  ]);
});

test("a page keeps its empty thread and the choices made for it across a host restart", async () => {
  const host = await startHost();
  const root = path.join(host.root, "second");
  mkdirSync(root);
  const [page, other] = [await connected(host), await connected(host)];
  await page.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });
  const modelRef = { providerId: "fixture", name: "next-model" };
  const { sessionId } = page.state.view;
  await page.invoke("switchPaneModel", { request: { sessionId, modelRef } });
  await page.invoke("setWorkLocation", { workLocation: "worktree" });
  await page.invoke("setApprovalLevel", { approvalLevel: "bypass-approval" });
  // Another page decides where new pages start.
  await other.bootstrap({ workspaceRoot: host.workspaceRoot, workspaceBinding: "project" });

  await host.restart();
  const restored = await page.poll();
  assert.equal(shown(restored), sessionId);
  assert.equal(restored.workspaceRoot, root);
  assert.deepEqual(restored.config.activeModel, modelRef);
  assert.equal(restored.git.workLocation, "worktree");
  assert.equal(restored.conversation.approvalLevel, "bypass-approval");
});

test("the first command after a host restart loads the page's thread", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Stored");
  const page = await connected(host);
  await page.open(thread);
  await host.restart();
  const modelRef = { providerId: "fixture", name: "next-model" };
  const selected = await page.invoke("switchPaneModel", {
    request: { sessionId: thread, modelRef },
  });
  assert.equal(shown(selected), thread);
  assert.deepEqual(selected.config.activeModel, modelRef);
});

test("a page whose view fails to load is told to connect again", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Stored");
  const page = await connected(host);
  const { runtime } = host.service["controllers"];
  vi.spyOn(runtime, "refreshTodoSnapshotForBundle").mockRejectedValueOnce(new Error("Offline"));
  await assert.rejects(
    host.service.syncPage({
      ...page.state,
      revision: page.state.revision + 1,
      view: { sessionId: thread, paneSessionIds: [] },
    }),
    /Offline/,
  );
  assert.equal(page.closed, true);
});

test.each(["free", "main"])("a new worktree resolves %s at first send", async (base) => {
  const names = { worktreeName: "spirit-task", branchName: "spirit/task" };
  const host = await startHost({ model: () => ({ text: JSON.stringify(names) }) });
  initRepository(host.workspaceRoot, "free");
  await host.service.refreshGitSnapshot();
  const page = await connected(host);
  await page.invoke("setWorkLocation", { workLocation: "worktree" });
  await page.invoke("setPendingGitBranch", { branch: base });
  await page.invoke("submitUserTurn", { text: "Start in a new checkout" });
  await host.settle(page.state.view.sessionId);
  const snapshot = await page.poll();
  assert.notEqual(snapshot.workspaceRoot, host.workspaceRoot);
  const branch = execFileSync("git", ["branch", "--show-current"], {
    cwd: snapshot.workspaceRoot,
    encoding: "utf8",
  }).trim();
  assert.equal(branch, base === "free" ? "free" : names.branchName);
  assert.equal(snapshot.git.branch, branch);
  assert.equal(host.rpc("session.generateWorktreeNames").length, base === "free" ? 0 : 1);
});

test("switching a draft back to the main checkout immediately shows the newly occupied branch", async () => {
  const host = await startHost();
  initRepository(host.workspaceRoot, "free");
  await host.service.refreshGitSnapshot();
  const page = await connected(host);
  await page.invoke("setWorkLocation", { workLocation: "worktree" });
  await page.invoke("setPendingGitBranch", { branch: "free" });
  await page.invoke("submitUserTurn", { text: "Start in a new checkout" });
  await host.settle(page.state.view.sessionId);

  const draft = await page.invoke("resetSession");
  assert.equal(draft.git.branch, "free");
  const local = await page.invoke("switchPaneWorkspace", {
    request: {
      sessionId: page.state.view.sessionId,
      workspaceRoot: host.workspaceRoot,
      workspaceBinding: "project",
    },
  });
  assert.equal(local.workspaceRoot, host.workspaceRoot);
  assert.equal(local.git.selectedBranch, "main");
  const linked = local.git.worktrees?.find((tree) => tree.path === draft.workspaceRoot);
  assert.ok(linked);
  assert.equal(linked.branch, "free");
  assert.equal(linked.isCurrent, false);
});

test("a page follows an existing worktree's HEAD and submits there without creating another checkout", async () => {
  const host = await startHost();
  const root = host.workspaceRoot;
  const linked = path.join(host.root, "linked");
  initRepository(root, "topic", "free");
  execFileSync("git", ["worktree", "add", "-q", linked, "topic"], { cwd: root });
  await host.service.refreshGitSnapshot();
  const page = host.page();
  const local = await page.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });
  assert.equal(local.git.worktrees?.find((tree) => !tree.isCurrent)?.branch, "topic");
  await page.invoke("setPendingGitBranch", { branch: "free" });
  const switched = await page.bootstrap({ workspaceRoot: linked, workspaceBinding: "project" });
  assert.equal(switched.git.selectedBranch, "topic");
  assert.equal(switched.git.worktrees?.find((tree) => !tree.isCurrent)?.branch, "main");
  await page.invoke("setWorkLocation", { workLocation: "worktree" });
  await page.invoke("setPendingGitBranch", { branch: "main" });
  const resumed = await page.invoke("setWorkLocation", { workLocation: "local" });
  assert.equal(resumed.git.selectedBranch, "topic");
  await page.invoke("submitUserTurn", { text: "Check this checkout" });
  await host.settle(page.state.view.sessionId);
  assert.equal((await page.poll()).workspaceRoot, linked);
  assert.equal(host.rpc("session.create").at(-1)?.params.workspaceRoot, linked);
  assert.equal(host.rpc("session.generateWorktreeNames").length, 0);
});

test("a branch checked out in one page's pane shows on every page of the project", async () => {
  const host = await startHost();
  const root = path.join(host.root, "second");
  mkdirSync(root);
  for (const directory of [host.workspaceRoot, root]) initRepository(directory, "topic");
  await host.service.refreshGitSnapshot();
  for (const workspaceRoot of [host.workspaceRoot, root]) {
    const pages = [await connected(host), await connected(host)];
    for (const page of pages) await page.bootstrap({ workspaceRoot, workspaceBinding: "project" });
    const result = await pages[0]!.invoke("checkoutPaneGitBranch", {
      request: { sessionId: pages[0]!.state.view.sessionId, branch: "topic" },
    });
    assert.equal(result.git.branch, "topic");
    assert.equal((await pages[1]!.poll()).git.branch, "topic");
  }
});

test("a page can commit and inspect MCP servers before its thread has run", async () => {
  const host = await startHost();
  initRepository(host.workspaceRoot);
  writeFileSync(path.join(host.workspaceRoot, "new.txt"), "new");
  await host.service.refreshGitSnapshot();
  const page = await connected(host);
  await assert.rejects(page.invoke("inspectMcpServer", { name: "missing" }), /missing/);
  await page.invoke("submitGitChip", { request: { action: "commit" } });
  await host.settle(page.state.view.sessionId);
  assert.equal(texts(await page.poll())?.length, 2);
});

test("pages that are gone are not where extension tabs open", async () => {
  const host = await startHost();
  const [open, gone] = [await connected(host), host.page()];
  await gone.bootstrap();
  const disconnect = await gone.connect();
  const pending = gone.poll();
  disconnect();
  await pending;
  assert.equal(host.service["controllers"].pages.latestWindowId(), open.state.windowId);
});

test("a model chosen on a page becomes the default without changing the foreground thread", async () => {
  const host = await startHost();
  const before = (await host.service.poll()).config.activeModel;
  const modelRef = { providerId: before.providerId, name: "next-model" };
  const page = await connected(host);
  await page.invoke("switchPaneModel", {
    request: { sessionId: page.state.view.sessionId, modelRef },
  });
  assert.deepEqual((await page.poll()).config.activeModel, modelRef);
  assert.deepEqual((await host.service.poll()).config.activeModel, before);
  // Saving another setting keeps both.
  await page.invoke("updateConfig", { request: { trayIcon: false } });
  const foreground = (await host.service.updateConfig({ composerPredictions: false })).config;
  assert.deepEqual(foreground.activeModel, before);
  assert.equal(foreground.trayIcon, false);
  assert.deepEqual((await (await connected(host)).poll()).config.activeModel, modelRef);
  await page.bootstrap({ workspaceRoot: host.workspaceRoot, workspaceBinding: "project" });
  assert.deepEqual((await host.service.poll()).config.activeModel, before);
});

test("an empty thread that already has a runtime does not follow the page to another project", async () => {
  const host = await startHost();
  const root = path.join(host.root, "second");
  mkdirSync(root);
  const page = await connected(host);
  const { sessionId } = page.state.view;
  await page.invoke("switchPaneModel", {
    request: { sessionId, modelRef: { providerId: "fixture", name: "next-model" } },
  });
  await page.invoke("setApprovalLevel", { approvalLevel: "bypass-approval" });
  const since = host.rpcCalls.length;
  await page.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });
  assert.equal((await page.poll()).conversation.approvalLevel, "default");
  await page.invoke("submitUserTurn", { text: "In the second project" });
  await host.settle(page.state.view.sessionId);
  assert.notEqual(page.state.view.sessionId, sessionId);
  assert.deepEqual(
    host.rpc("session.create", since).map(({ params }: any) => params.workspaceRoot),
    [root],
  );
});

test("a page keeps its empty thread, branch and rules when the foreground moves to another project", async () => {
  const host = await startHost();
  initRepository(host.workspaceRoot);
  writeFileSync(path.join(host.workspaceRoot, "AGENTS.md"), "Be brief.");
  const root = path.join(host.root, "second");
  mkdirSync(root);
  const { workspaceRoot } = await host.service.bootstrap({
    workspaceRoot: host.workspaceRoot,
    workspaceBinding: "project",
  });
  const page = await connected(host);
  await page.bootstrap({ workspaceRoot, workspaceBinding: "project" });
  const before = await page.poll();
  assert.equal(before.git.branch, "main");
  assert.ok(before.rulesList.length > 0);
  await host.service.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });
  assert.equal((await host.service.poll()).workspaceRoot, root);
  // Another page changing something sends every page a new frame.
  const since = page.frames.length;
  await (await connected(host)).invoke("updateConfig", { request: { trayIcon: false } });
  await vi.waitFor(() => assert.ok(page.frames.length > since));
  const after = page.frames.at(-1)!.snapshot;
  assert.equal(shown(after), shown(before));
  assert.equal(after.workspaceRoot, workspaceRoot);
  assert.equal(after.git.branch, "main");
  assert.deepEqual(after.rulesList, before.rulesList);
});

test("a command for a thread another page deleted does not run on its replacement", async () => {
  const host = await startHost();
  const thread = await storedThread(host, "Delete me");
  const page = host.page();
  await page.open(thread);
  await host.service.deleteSession(thread);
  await assert.rejects(page.invoke("submitUserTurn", { text: "For the thread" }), /not found/i);
  assert.equal(page.state.view.sessionId, thread);
  const replacement = await page.poll();
  assert.notEqual(shown(replacement), thread);
  assert.deepEqual(texts(replacement), []);
});

/** Holds the SessionStart hooks of `sessionId` until the returned function is called. */
function holdSessionStart(host: DaemonHostHarness, sessionId: string): () => void {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const call = host.client.call.bind(host.client);
  host.client.call = async (method, params) => {
    const isHeld = (params as { sessionId?: string } | undefined)?.sessionId === sessionId;
    if (method === "session.runSessionStart" && isHeld) await held;
    return call(method, params);
  };
  return release;
}

test("a message stays with its thread when the foreground changes before it is sent", async () => {
  const host = await startHost();
  const other = await storedThread(host, "Other");
  const { sessionId } = (await host.service.beginSplitPaneSession({ paneId: "right" })) as {
    sessionId: string;
  };
  await host.service.focusPaneSession({ sessionId });
  const release = holdSessionStart(host, sessionId);
  const sending = host.service.submitUserTurn({ text: "For the pane", sessionId });
  await host.service.openSession(other);
  release();
  await sending;
  await host.settle(sessionId);
  assert.deepEqual(
    host.bundle(sessionId).messages.map(({ content }: { content: string }) => content),
    ["For the pane", "ok"],
  );
  assert.equal(host.bundle(other).messages.length, 2);
});

test("messages of two pages wait for the SessionStart hooks and keep their order", async () => {
  const host = await startHost();
  const [first, second] = [await connected(host), await connected(host)];
  const { sessionId } = first.state.view;
  await second.open(sessionId);
  const release = holdSessionStart(host, sessionId);
  const since = host.rpcCalls.length;
  const sending = [first, second].map((page, index) =>
    page.invoke("submitUserTurn", { text: `Message ${index + 1}` }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(host.rpc("session.submitUserTurn", since), []);
  release();
  await Promise.all(sending);
  await host.settle(sessionId);
  await vi.waitFor(async () =>
    assert.deepEqual(texts(await first.poll()), ["Message 1", "ok", "Message 2", "ok"]),
  );
});

test("a queued command stays in its project when the foreground leaves the page's thread", async () => {
  const host = await startHost();
  const root = path.join(host.root, "second");
  mkdirSync(root);
  for (const directory of [host.workspaceRoot, root]) {
    writeFileSync(path.join(directory, "note.txt"), "old");
  }
  await host.turn("Work");
  const page = await connected(host);
  await page.open(shown(await host.service.poll())!);
  const moving = host.service.bootstrap({ workspaceRoot: root, workspaceBinding: "project" });
  await page.invoke("writeWorkspaceTextFile", {
    request: { relativePath: "note.txt", text: "new" },
  });
  await moving;
  const read = (directory: string) => readFileSync(path.join(directory, "note.txt"), "utf8");
  assert.deepEqual([read(host.workspaceRoot), read(root)], ["new", "old"]);
});

test("a page can send again after its thread failed to get a runtime", async () => {
  const host = await startHost();
  const page = await connected(host);
  const call = host.client.call.bind(host.client);
  host.client.call = async (method, params) => {
    if (method === "session.attach") throw new Error("Daemon is restarting");
    return call(method, params);
  };
  await assert.rejects(page.invoke("submitUserTurn", { text: "First try" }), /restarting/);
  const failed = await page.poll();
  assert.equal(failed.runtimeReady, true);
  assert.match(failed.runtimeError ?? "", /restarting/);
  host.client.call = call;
  await page.invoke("submitUserTurn", { text: "Second try" });
  await host.settle(page.state.view.sessionId);
  const sent = await page.poll();
  assert.deepEqual(texts(sent), ["Second try", "ok"]);
  assert.ok(!sent.runtimeError);
});

test("a new foreground thread does not take over the empty thread of a page", async () => {
  const host = await startHost();
  const { workspaceRoot } = await host.service.poll();
  const page = await connected(host);
  await page.bootstrap({ workspaceRoot, workspaceBinding: "project" });
  await page.invoke("setApprovalLevel", { approvalLevel: "bypass-approval" });
  await host.turn("Work");
  const foreground = await host.service.resetSession();
  assert.notEqual(shown(foreground), page.state.view.sessionId);
  assert.equal((await page.poll()).conversation.approvalLevel, "bypass-approval");
});
