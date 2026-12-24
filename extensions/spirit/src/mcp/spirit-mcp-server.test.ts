import assert from "node:assert/strict";
import path from "node:path";

import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  SPIRIT_SESSION_KEY,
  type SpiritDesktopActionHost,
  type SpiritCatalogModel,
  type SpiritMoveSessionWorkspaceResult,
  type SpiritSessionInfo,
  type SpiritWorkspaceEntry,
  type SpiritWorkspaceTarget,
} from "@spiritagent/extension-sdk";
import { test, vi, expect } from "vitest";

import { resolveSpiritLocale } from "../locales.js";
import {
  createSpiritMcpServer,
  MOVE_WORKSPACE_TOOL_NAME,
  NO_WORKSPACE_TARGET,
  normalizeWorkspacePathKey,
} from "./spirit-mcp-server.js";

interface HarnessOptions {
  listModels?: () => Promise<SpiritCatalogModel[]>;
  initialWorkspaces?: SpiritWorkspaceEntry[];
  session?: SpiritSessionInfo;
  productName?: string;
  locale?: string;
  onMoveWorkspace?: (
    sessionId: string,
    target: SpiritWorkspaceTarget,
  ) => Promise<SpiritMoveSessionWorkspaceResult>;
}

async function connectHarness(options: HarnessOptions = {}) {
  let workspaces: SpiritWorkspaceEntry[] = [...(options.initialWorkspaces ?? [])];
  const changeListeners = new Set<(entries: SpiritWorkspaceEntry[]) => void>();
  let currentSession = options.session;
  const moveCalls: Array<{ sessionId: string; target: SpiritWorkspaceTarget }> = [];
  const abortController = new AbortController();

  let listCalls = 0;
  const host = {
    models: { list: options.listModels ?? (async () => []) },
    workspaces: {
      list: async () => {
        listCalls += 1;
        return [...workspaces];
      },
      onChange: (listener: (entries: SpiritWorkspaceEntry[]) => void) => {
        changeListeners.add(listener);
        return () => {
          changeListeners.delete(listener);
        };
      },
    },
    sessions: {
      get: async (sessionId: string) =>
        currentSession && currentSession.sessionId === sessionId ? currentSession : undefined,
      moveWorkspace: async (
        sessionId: string,
        target: SpiritWorkspaceTarget,
      ): Promise<SpiritMoveSessionWorkspaceResult> => {
        moveCalls.push({ sessionId, target });
        if (options.onMoveWorkspace) {
          return options.onMoveWorkspace(sessionId, target);
        }
        const previousWorkspaceRoot = currentSession?.workspaceRoot ?? "/home/user";
        const previousWorkspaceBinding = currentSession?.workspaceBinding ?? "none";
        const nextRoot = target.kind === "none" ? "/home/user" : target.workspaceRoot;
        const nextBinding = target.kind === "none" ? "none" : "workspace";
        currentSession = {
          sessionId,
          sessionKind: currentSession?.sessionKind ?? "default",
          workspaceRoot: nextRoot,
          workspaceBinding: nextBinding,
          workLocation: "local",
        };
        return {
          unchanged: false,
          previousWorkspaceRoot,
          previousWorkspaceBinding,
          session: currentSession,
        };
      },
    },
  } as unknown as SpiritDesktopActionHost;

  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createSpiritMcpServer({
    host,
    product: { name: options.productName ?? "Spirit" },
    locale: options.locale ?? "en-US",
    signal: abortController.signal,
  });

  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  const notifications: Array<Record<string, unknown>> = [];
  client.onmessage = (message) => {
    const record = message as Record<string, unknown>;
    if (record.id !== undefined) {
      pending.get(record.id as number)?.(record);
      pending.delete(record.id as number);
    } else if (typeof record.method === "string") {
      notifications.push(record);
    }
  };

  await server.connect(serverSide);
  await client.start();

  let nextId = 1;
  const request = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      void client.send({ jsonrpc: "2.0", id, method, params });
    });

  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {
      experimental: { [SPIRIT_ACCESS_KEY]: {}, [SPIRIT_SESSION_KEY]: {} },
    },
    clientInfo: { name: "test", version: "1.0.0" },
  });
  await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    request,
    notifications,
    moveCalls,
    getListCalls: () => listCalls,
    resetListCalls: () => {
      listCalls = 0;
    },
    getListenerCount: () => changeListeners.size,
    setWorkspaces: (next: SpiritWorkspaceEntry[]) => {
      workspaces = [...next];
      for (const listener of changeListeners) {
        listener([...workspaces]);
      }
    },
    setWorkspacesSilently: (next: SpiritWorkspaceEntry[]) => {
      workspaces = [...next];
    },
    setSession: (next: SpiritSessionInfo | undefined) => {
      currentSession = next;
    },
    close: async () => {
      await server.close();
      await client.close();
    },
  };
}

function approvalTitle(result: unknown): string {
  const { title, skip = false } = result as { title: string; skip?: boolean };
  assert.equal(skip, false);
  return title;
}

test("move_workspace exposes dynamic workspace enum plus none and emits notifications/tools/list_changed", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const harness = await connectHarness({
    initialWorkspaces: [{ path: wsA, label: "alpha" }],
  });

  try {
    assert.equal(harness.getListenerCount(), 1);
    const initial = (await harness.request("tools/list")).result as {
      tools: Array<{
        name: string;
        inputSchema: { properties?: { workspace?: { enum?: string[] } } };
        ["_meta"]?: Record<string, unknown>;
      }>;
    };
    const tool = initial.tools.find((entry) => entry.name === MOVE_WORKSPACE_TOOL_NAME);
    assert.ok(tool);
    assert.deepEqual(tool.inputSchema.properties?.workspace?.enum, [wsA, NO_WORKSPACE_TARGET]);
    assert.deepEqual(tool["_meta"]?.[SPIRIT_ACCESS_KEY], { perCall: true });
    assert.equal(harness.notifications.length, 0);

    harness.setWorkspaces([{ path: wsA, label: "alpha" }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(harness.notifications.length, 0);

    harness.setWorkspaces([
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
      harness.notifications.some((n) => n.method === "notifications/tools/list_changed"),
      true,
    );

    const updated = (await harness.request("tools/list")).result as {
      tools: Array<{
        name: string;
        inputSchema: { properties?: { workspace?: { enum?: string[] } } };
      }>;
    };
    const updatedTool = updated.tools.find((entry) => entry.name === MOVE_WORKSPACE_TOOL_NAME);
    assert.deepEqual(updatedTool?.inputSchema.properties?.workspace?.enum, [
      wsA,
      wsB,
      NO_WORKSPACE_TARGET,
    ]);
  } finally {
    await harness.close();
  }
  assert.equal(harness.getListenerCount(), 0);
});

test("move_workspace enum falls back cleanly to [none] when no workspaces exist", async () => {
  const harness = await connectHarness({ initialWorkspaces: [] });
  try {
    const listed = (await harness.request("tools/list")).result as {
      tools: Array<{
        name: string;
        inputSchema: { properties?: { workspace?: { enum?: string[] } } };
      }>;
    };
    const tool = listed.tools.find((entry) => entry.name === MOVE_WORKSPACE_TOOL_NAME);
    assert.deepEqual(tool?.inputSchema.properties?.workspace?.enum, [NO_WORKSPACE_TARGET]);
  } finally {
    await harness.close();
  }
});

test("spirit/access/resolve localizes prompts with product.name, skips same workspace, and rejects unknown targets", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const harness = await connectHarness({
    productName: "Spirit Dev",
    initialWorkspaces: [
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ],
    session: {
      sessionId: "sess-1",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
  });

  try {
    const sessionMeta = {
      [SPIRIT_SESSION_KEY]: { sessionId: "sess-1", sessionKind: "default" },
    };

    const sameWorkspace = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsA },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.deepEqual(sameWorkspace.result, { skip: true });

    const toBetaEn = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
      _meta: sessionMeta,
    });
    const betaTitleEn = approvalTitle(toBetaEn.result);
    assert.match(betaTitleEn, /Spirit Dev.*beta/);

    const toBetaZh = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "zh-Hans-CN",
      _meta: sessionMeta,
    });
    const betaTitleZh = approvalTitle(toBetaZh.result);
    assert.match(betaTitleZh, /Spirit Dev.*beta/);
    assert.notEqual(betaTitleZh, betaTitleEn);

    const toNoneZh = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: NO_WORKSPACE_TARGET },
      locale: "zh-Hans-CN",
      _meta: sessionMeta,
    });
    assert.match(approvalTitle(toNoneZh.result), /Spirit Dev.*无工作区/);

    harness.setSession({
      sessionId: "sess-1",
      sessionKind: "default",
      workspaceRoot: "/home/user",
      workspaceBinding: "none",
      workLocation: "local",
    });
    const sameNone = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: NO_WORKSPACE_TARGET },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.deepEqual(sameNone.result, { skip: true });

    // Leaving a worktree changes the binding even when the root matches.
    harness.setSession({
      sessionId: "sess-1",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "worktree",
      worktreePath: path.resolve("/repos/alpha.worktrees/wt-1"),
      worktreeBranch: "feat/demo",
    });
    const fromWorktree = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsA },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.match(approvalTitle(fromWorktree.result), /Spirit Dev.*alpha/);

    const unknown = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: path.resolve("/repos/unknown") },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.match(String((unknown.error as { message?: string } | undefined)?.message), /Unknown/);
  } finally {
    await harness.close();
  }
});

test("move_workspace executes host.sessions.moveWorkspace, handles none, and rejects missing session context", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const harness = await connectHarness({
    initialWorkspaces: [
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ],
    session: {
      sessionId: "sess-42",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
    onMoveWorkspace: async (sessionId, target) => {
      if (target.kind === "none") {
        return {
          unchanged: false,
          previousWorkspaceRoot: wsA,
          previousWorkspaceBinding: "workspace",
          session: {
            sessionId,
            sessionKind: "default",
            workspaceRoot: "/home/user",
            workspaceBinding: "none",
            workLocation: "local",
          },
        };
      }
      return {
        unchanged: false,
        previousWorkspaceRoot: wsA,
        previousWorkspaceBinding: "workspace",
        session: {
          sessionId,
          sessionKind: "default",
          workspaceRoot: target.workspaceRoot,
          workspaceBinding: "workspace",
          workLocation: "local",
        },
        untrustedCapabilitiesSkipped: true,
      };
    },
  });

  try {
    const missingMeta = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
    })) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    assert.equal(missingMeta.result?.isError, true);
    assert.match(missingMeta.result?.content?.[0]?.text ?? "", /Missing caller session context/);

    const moveToB = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      _meta: { [SPIRIT_SESSION_KEY]: { sessionId: "sess-42", sessionKind: "default" } },
    })) as { result?: { structuredContent?: Record<string, unknown>; isError?: boolean } };
    assert.notEqual(moveToB.result?.isError, true);
    assert.deepEqual(moveToB.result?.structuredContent, {
      unchanged: false,
      previousWorkspace: wsA,
      workspace: wsB,
      workspaceBinding: "workspace",
      workLocation: "local",
      untrustedCapabilitiesSkipped: true,
    });
    assert.deepEqual(harness.moveCalls[0], {
      sessionId: "sess-42",
      target: { kind: "workspace", workspaceRoot: wsB },
    });

    const moveToNone = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: NO_WORKSPACE_TARGET },
      _meta: { [SPIRIT_SESSION_KEY]: { sessionId: "sess-42", sessionKind: "default" } },
    })) as { result?: { structuredContent?: Record<string, unknown>; isError?: boolean } };
    assert.notEqual(moveToNone.result?.isError, true);
    assert.deepEqual(moveToNone.result?.structuredContent, {
      unchanged: false,
      previousWorkspace: wsA,
      workspace: NO_WORKSPACE_TARGET,
      workspaceBinding: "none",
      workLocation: "local",
    });
    assert.deepEqual(harness.moveCalls[1], {
      sessionId: "sess-42",
      target: { kind: "none" },
    });
  } finally {
    await harness.close();
  }
});

test("spirit/access/resolve enforces exact schema parity and syncs workspaces from host.workspaces.list()", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const harness = await connectHarness({
    initialWorkspaces: [{ path: wsA, label: "alpha" }],
    session: {
      sessionId: "sess-parity",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
  });

  try {
    const sessionMeta = {
      [SPIRIT_SESSION_KEY]: { sessionId: "sess-parity", sessionKind: "default" },
    };

    const extraKey = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: NO_WORKSPACE_TARGET, extra: "nope" },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.match(
      String((extraKey.error as { message?: string } | undefined)?.message),
      /Unexpected argument/,
    );

    for (const badWorkspace of [
      ` ${wsA} `,
      `${wsA}${path.sep}`,
      "alpha",
      ` ${NO_WORKSPACE_TARGET} `,
    ]) {
      const rejected = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
        name: MOVE_WORKSPACE_TOOL_NAME,
        arguments: { workspace: badWorkspace },
        locale: "en-US",
        _meta: sessionMeta,
      });
      assert.match(
        String((rejected.error as { message?: string } | undefined)?.message),
        /Unknown workspace/,
        `expected ${JSON.stringify(badWorkspace)} to be rejected`,
      );
    }

    // Access resolution must refresh the schema even if the change event was missed.
    harness.setWorkspacesSilently([
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ]);
    const resolved = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.match(approvalTitle(resolved.result), /beta/);

    const called = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      _meta: sessionMeta,
    })) as { result?: { structuredContent?: Record<string, unknown>; isError?: boolean } };
    assert.notEqual(called.result?.isError, true);
    assert.equal(called.result?.structuredContent?.workspace, wsB);
  } finally {
    await harness.close();
  }
});

test("spirit/access/resolve fails fast when session context is missing or session does not exist", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const harness = await connectHarness({
    initialWorkspaces: [
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ],
    session: {
      sessionId: "sess-known",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
  });

  try {
    const missingContext = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
    });
    assert.match(
      String((missingContext.error as { message?: string } | undefined)?.message),
      /Missing caller session context/,
    );

    const unknownSession = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
      _meta: { [SPIRIT_SESSION_KEY]: { sessionId: "sess-deleted", sessionKind: "default" } },
    });
    assert.match(
      String((unknownSession.error as { message?: string } | undefined)?.message),
      /Unknown session/,
    );
  } finally {
    await harness.close();
  }
});

function setupConnection(list: () => Promise<SpiritWorkspaceEntry[]>) {
  const unsubscribe = vi.fn();
  const workspaces = { list: vi.fn(list), onChange: vi.fn(() => unsubscribe) };
  const controller = new AbortController();
  const server = createSpiritMcpServer({
    host: { workspaces, sessions: {} } as unknown as SpiritDesktopActionHost,
    product: { name: "Spirit" },
    locale: "en-US",
    signal: controller.signal,
  });
  const [, transport] = InMemoryTransport.createLinkedPair();
  return { server, controller, transport, workspaces, unsubscribe };
}

test("an aborted connection never subscribes to workspace changes", async () => {
  const { server, controller, transport, workspaces } = setupConnection(async () => []);
  controller.abort();
  await assert.rejects(server.connect(transport), /closed or aborted/);
  assert.equal(workspaces.onChange.mock.calls.length, 0);
  assert.equal(workspaces.list.mock.calls.length, 0);
});

test("a failed initial workspace listing releases its subscription", async () => {
  const { server, transport, unsubscribe } = setupConnection(async () => {
    throw new Error("list failed");
  });
  await assert.rejects(server.connect(transport), /list failed/);
  assert.equal(unsubscribe.mock.calls.length, 1);
});

test("closing during the initial workspace listing prevents transport startup", async () => {
  let resolveList!: (entries: SpiritWorkspaceEntry[]) => void;
  const listing = new Promise<SpiritWorkspaceEntry[]>((resolve) => {
    resolveList = resolve;
  });
  const { server, transport, workspaces, unsubscribe } = setupConnection(() => listing);
  const start = vi.spyOn(transport, "start");
  const connecting = server.connect(transport);
  await vi.waitFor(() => assert.equal(workspaces.list.mock.calls.length, 1));
  assert.equal(workspaces.onChange.mock.calls.length, 1);

  await server.close();
  assert.equal(unsubscribe.mock.calls.length, 1);
  resolveList([{ path: path.resolve("/repos/alpha"), label: "alpha" }]);
  await assert.rejects(connecting, /closed or aborted/);
  assert.equal(start.mock.calls.length, 0);
  assert.equal(unsubscribe.mock.calls.length, 1);
});

test("locales safely preserve $-patterns and ignore Object.prototype keys", async () => {
  const dollarWorkspaceName = "a$$b-$&-c$`d-$'e";
  const dollarWorkspace = path.resolve("/repos", dollarWorkspaceName);
  const dollarProduct = "Spirit $$ $& $` $'";
  const harness = await connectHarness({
    productName: dollarProduct,
    initialWorkspaces: [{ path: dollarWorkspace, label: dollarWorkspaceName }],
    session: {
      sessionId: "sess-locale",
      sessionKind: "default",
      workspaceRoot: "/home/user",
      workspaceBinding: "none",
      workLocation: "local",
    },
  });

  try {
    const sessionMeta = {
      [SPIRIT_SESSION_KEY]: { sessionId: "sess-locale", sessionKind: "default" },
    };

    const dollarPrompt = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: dollarWorkspace },
      locale: "en-US",
      _meta: sessionMeta,
    });
    const title = approvalTitle(dollarPrompt.result);
    assert.ok(title.includes(dollarProduct) && title.includes(dollarWorkspaceName));

    for (const protoLocale of ["constructor", "toString", "valueOf", "hasOwnProperty-xx"]) {
      assert.equal(resolveSpiritLocale(protoLocale), "en-US");
      const fallbackPrompt = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
        name: MOVE_WORKSPACE_TOOL_NAME,
        arguments: { workspace: dollarWorkspace },
        locale: protoLocale,
        _meta: sessionMeta,
      });
      assert.deepEqual(fallbackPrompt.result, dollarPrompt.result);
    }
  } finally {
    await harness.close();
  }
});

test("move_workspace uses live cached workspaces on hit and only calls host.workspaces.list() on miss", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsB = path.resolve("/repos/beta");
  const wsC = path.resolve("/repos/gamma");
  const harness = await connectHarness({
    initialWorkspaces: [
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
    ],
    session: {
      sessionId: "sess-cache",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
  });

  try {
    assert.equal(harness.getListCalls(), 1, "initial connect lists workspaces once");
    harness.resetListCalls();
    const sessionMeta = {
      [SPIRIT_SESSION_KEY]: { sessionId: "sess-cache", sessionKind: "default" },
    };

    // Steady-state access resolve + move_workspace for cached workspace makes zero list() calls.
    const access = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.match(approvalTitle(access.result), /beta/);

    const moved = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      _meta: sessionMeta,
    })) as { result?: { isError?: boolean } };
    assert.notEqual(moved.result?.isError, true);
    assert.equal(harness.getListCalls(), 0);

    // Live onChange updates the cache so newly added workspaces also avoid list() calls.
    harness.setWorkspaces([
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
      { path: wsC, label: "gamma" },
    ]);
    await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsC },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.equal(harness.getListCalls(), 0);

    // Silent addition (missed event) falls back to host.workspaces.list() once on miss, then caches.
    const wsD = path.resolve("/repos/delta");
    harness.setWorkspacesSilently([
      { path: wsA, label: "alpha" },
      { path: wsB, label: "beta" },
      { path: wsC, label: "gamma" },
      { path: wsD, label: "delta" },
    ]);
    await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsD },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.equal(harness.getListCalls(), 1);
    await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsD },
      _meta: sessionMeta,
    });
    assert.equal(harness.getListCalls(), 1);
  } finally {
    await harness.close();
  }
});

test("move_workspace resyncs stale cached workspaces when host.sessions.moveWorkspace fails", async () => {
  const wsA = path.resolve("/repos/alpha");
  const wsDeleted = path.resolve("/repos/deleted");
  const harness = await connectHarness({
    initialWorkspaces: [
      { path: wsA, label: "alpha" },
      { path: wsDeleted, label: "deleted" },
    ],
    session: {
      sessionId: "sess-stale",
      sessionKind: "default",
      workspaceRoot: wsA,
      workspaceBinding: "workspace",
      workLocation: "local",
    },
    onMoveWorkspace: async (_sid, target) => {
      if (target.kind === "workspace" && target.workspaceRoot === wsDeleted) {
        throw new Error("Workspace directory no longer exists.");
      }
      throw new Error("unexpected");
    },
  });

  try {
    harness.resetListCalls();
    harness.setWorkspacesSilently([{ path: wsA, label: "alpha" }]);

    const sessionMeta = {
      [SPIRIT_SESSION_KEY]: { sessionId: "sess-stale", sessionKind: "default" },
    };
    const failed = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsDeleted },
      _meta: sessionMeta,
    })) as { result?: { isError?: boolean } };
    assert.equal(failed.result?.isError, true);
    assert.equal(
      harness.getListCalls(),
      1,
      "failed moveWorkspace should resync stale workspace cache",
    );

    const listed = (await harness.request("tools/list")).result as {
      tools: Array<{
        name: string;
        inputSchema: { properties?: { workspace?: { enum?: string[] } } };
      }>;
    };
    const tool = listed.tools.find((entry) => entry.name === MOVE_WORKSPACE_TOOL_NAME);
    assert.deepEqual(tool?.inputSchema.properties?.workspace?.enum, [wsA, NO_WORKSPACE_TARGET]);
  } finally {
    await harness.close();
  }
});

test("normalizeWorkspacePathKey preserves platform case semantics and root paths", () => {
  assert.equal(normalizeWorkspacePathKey("/", "linux"), "/");
  assert.equal(normalizeWorkspacePathKey("///", "linux"), "/");
  assert.notEqual(
    normalizeWorkspacePathKey("/repos/Alpha", "linux"),
    normalizeWorkspacePathKey("/repos/alpha", "linux"),
  );
  assert.equal(normalizeWorkspacePathKey("/repos/Alpha/", "linux"), "/repos/Alpha");

  assert.equal(normalizeWorkspacePathKey("/", "darwin"), "/");
  assert.equal(
    normalizeWorkspacePathKey("/repos/Alpha", "darwin"),
    normalizeWorkspacePathKey("/repos/alpha", "darwin"),
  );

  assert.equal(normalizeWorkspacePathKey("C:\\", "win32"), "c:/");
  assert.equal(normalizeWorkspacePathKey("C:/", "win32"), "c:/");
  assert.equal(normalizeWorkspacePathKey("c:\\\\", "win32"), "c:/");
  assert.equal(
    normalizeWorkspacePathKey("C:\\Repos\\Alpha\\", "win32"),
    normalizeWorkspacePathKey("c:/repos/alpha", "win32"),
  );
});

test("models searches effective capabilities and pages after filtering without loading a catalog at registration", async () => {
  const listModels = vi.fn(async (): Promise<SpiritCatalogModel[]> => [
    {
      id: "local::chat",
      ref: { providerId: "local", name: "chat" },
      providerDisplayName: "Local",
      preferences: { thinkingEnabled: false },
      profile: {
        name: "chat",
        displayName: "Studio",
        source: "catalog",
        capabilities: ["languageModel", "image"],
        contextLength: 12000,
        outputLimit: 4000,
        thinking: { switchable: true },
        effort: { values: ["low", "high"] },
        modes: ["short", "full"],
        serviceTiers: [{ id: "fast", maxInputTokens: 6000 }],
        pricing: { inputPerTokenUsd: "0.0001" },
      },
    },
    {
      id: "local::render",
      ref: { providerId: "local", name: "render" },
      providerDisplayName: "Local",
      preferences: {},
      profile: {
        name: "render",
        source: "described",
        description: "Studio renderer",
        capabilities: ["image", "render"],
      },
      operations: [
        {
          id: "render",
          output: "image",
          displayName: "Render",
          description: "Render an image",
          tool: { server: "render-tool", name: "create", jsPath: "render_tool_2.create" },
          optionsSchema: {
            type: "object",
            properties: { size: { type: "string", enum: ["small", "large"] } },
          },
        },
      ],
    },
    {
      id: "local::manual",
      ref: { providerId: "local", name: "manual" },
      providerDisplayName: "Local",
      preferences: {},
      profile: undefined,
    },
  ]);
  const harness = await connectHarness({ listModels });
  try {
    await harness.request("tools/list");
    assert.equal(listModels.mock.calls.length, 0);
    const query = async (args: Record<string, unknown>) => {
      const reply = await harness.request("tools/call", { name: "models", arguments: args });
      return (reply.result as { structuredContent: unknown }).structuredContent;
    };
    const first = await query({ capability: "image", query: "STUDIO", limit: 1 });
    assert.deepEqual(first, {
      total: 2,
      offset: 0,
      next_offset: 1,
      models: [
        {
          id: "local::chat",
          display_name: "Studio",
          provider: "Local",
          source: "catalog",
          capabilities: ["languageModel", "image"],
          context_length: 12000,
          output_limit: 4000,
          options: {
            effort: { values: ["low", "high"] },
            thinking: { switchable: true },
            mode: ["short", "full"],
            service_tier: [{ id: "fast", maxInputTokens: 6000 }],
          },
          preferences: { thinking: false },
          pricing: { inputPerTokenUsd: "0.0001" },
        },
      ],
    });
    expect(await query({ capability: "image", offset: 1 })).toMatchObject({
      total: 2,
      offset: 1,
      models: [
        {
          id: "local::render",
          operations: [
            {
              tool: "tools.render_tool_2.create",
              optionsSchema: { properties: { size: { enum: ["small", "large"] } } },
            },
          ],
        },
      ],
    });
    expect(await query({ capability: "render" })).toMatchObject({
      total: 1,
      models: [{ id: "local::render" }],
    });
    expect(await query({ capability: "languageModel" })).toMatchObject({
      total: 2,
      models: [{ id: "local::chat" }, { id: "local::manual" }],
    });
    assert.deepEqual(await query({ query: "missing" }), { total: 0, offset: 0, models: [] });
  } finally {
    await harness.close();
  }
});
