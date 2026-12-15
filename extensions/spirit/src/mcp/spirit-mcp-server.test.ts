import assert from "node:assert/strict";
import path from "node:path";

import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  SPIRIT_SESSION_KEY,
  type SpiritDesktopActionHost,
  type SpiritMoveSessionWorkspaceResult,
  type SpiritSessionInfo,
  type SpiritWorkspaceEntry,
  type SpiritWorkspaceTarget,
} from "@spiritagent/extension-sdk";
import { test } from "vitest";

import { formatMoveWorkspaceApproval, resolveSpiritLocale } from "../locales.js";
import {
  createSpiritMcpServer,
  MOVE_WORKSPACE_TOOL_NAME,
  NO_WORKSPACE_TARGET,
  normalizeWorkspacePathKey,
} from "./spirit-mcp-server.js";

interface HarnessOptions {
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

  const host = {
    workspaces: {
      list: async () => [...workspaces],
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

    // Identical workspace list emits no spurious list_changed notification.
    harness.setWorkspaces([{ path: wsA, label: "alpha" }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(harness.notifications.length, 0);

    // Adding a workspace updates the schema enum and emits notifications/tools/list_changed.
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

    // Moving to the workspace the session is already in skips approval.
    const sameWorkspace = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsA },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.deepEqual(sameWorkspace.result, { skip: true });

    // Moving to another workspace prompts with localized title + product.name interpolation.
    const toBetaEn = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "en-US",
      _meta: sessionMeta,
    });
    assert.deepEqual(toBetaEn.result, {
      title: "Allow Spirit Dev to move this session to beta?",
    });

    const toBetaZh = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
      locale: "zh-Hans-CN",
      _meta: sessionMeta,
    });
    assert.deepEqual(toBetaZh.result, {
      title: "是否允许 Spirit Dev 将此会话移动到 beta？",
    });

    // Moving to "none" prompts with localized No Workspace copy.
    const toNoneZh = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: NO_WORKSPACE_TARGET },
      locale: "zh-Hans-CN",
      _meta: sessionMeta,
    });
    assert.deepEqual(toNoneZh.result, {
      title: "是否允许 Spirit Dev 将此会话移动到无工作区？",
    });

    // Already in No Workspace skips approval for "none".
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

    // Moving from a worktree back to the same root does NOT skip approval.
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
    assert.deepEqual(fromWorktree.result, {
      title: "Allow Spirit Dev to move this session to alpha?",
    });

    // Unknown workspace rejects before prompting.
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
    // Missing session context returns an MCP tool error.
    const missingMeta = (await harness.request("tools/call", {
      name: MOVE_WORKSPACE_TOOL_NAME,
      arguments: { workspace: wsB },
    })) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    assert.equal(missingMeta.result?.isError, true);
    assert.match(missingMeta.result?.content?.[0]?.text ?? "", /Missing caller session context/);

    // Valid move to wsB returns structured result including untrustedCapabilitiesSkipped.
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

    // Valid move to "none" sends { kind: "none" } and returns workspace: "none".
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

    // Extra keys rejected before prompting.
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

    // Non-exact strings (padded, trailing slash, relative, padded none) rejected to match schema enum.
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

    // A workspace added to host.workspaces.list() without an onChange event is synced into the
    // tool schema during spirit/access/resolve so a subsequent tools/call succeeds.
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
    assert.deepEqual(resolved.result, {
      title: "Allow Spirit to move this session to beta?",
    });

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

test("server.connect guards against pre-aborted signals, close during list(), and list() failures without leaking listeners", async () => {
  // 1. Pre-aborted signal fails before subscribing or listing.
  {
    let onChangeCalled = 0;
    let listCalled = 0;
    const controller = new AbortController();
    controller.abort();
    const server = createSpiritMcpServer({
      host: {
        workspaces: {
          list: async () => {
            listCalled += 1;
            return [];
          },
          onChange: () => {
            onChangeCalled += 1;
            return () => {};
          },
        },
        sessions: {},
      } as unknown as SpiritDesktopActionHost,
      product: { name: "Spirit" },
      locale: "en-US",
      signal: controller.signal,
    });
    const [, serverSide] = InMemoryTransport.createLinkedPair();
    await assert.rejects(() => server.connect(serverSide), /closed or aborted/);
    assert.equal(onChangeCalled, 0);
    assert.equal(listCalled, 0);
  }

  // 2. Error during host.workspaces.list() cleans up workspace listener.
  {
    const listeners = new Set<() => void>();
    const controller = new AbortController();
    const server = createSpiritMcpServer({
      host: {
        workspaces: {
          list: async () => {
            throw new Error("list failed");
          },
          onChange: () => {
            const unsub = () => {
              listeners.delete(unsub);
            };
            listeners.add(unsub);
            return unsub;
          },
        },
        sessions: {},
      } as unknown as SpiritDesktopActionHost,
      product: { name: "Spirit" },
      locale: "en-US",
      signal: controller.signal,
    });
    const [, serverSide] = InMemoryTransport.createLinkedPair();
    await assert.rejects(() => server.connect(serverSide), /list failed/);
    assert.equal(listeners.size, 0);
  }

  // 3. Closing while host.workspaces.list() is pending prevents connect() and cleans up listeners.
  {
    const listeners = new Set<() => void>();
    const controller = new AbortController();
    let resolveList!: (entries: SpiritWorkspaceEntry[]) => void;
    const server = createSpiritMcpServer({
      host: {
        workspaces: {
          list: () =>
            new Promise<SpiritWorkspaceEntry[]>((resolve) => {
              resolveList = resolve;
            }),
          onChange: () => {
            const unsub = () => {
              listeners.delete(unsub);
            };
            listeners.add(unsub);
            return unsub;
          },
        },
        sessions: {},
      } as unknown as SpiritDesktopActionHost,
      product: { name: "Spirit" },
      locale: "en-US",
      signal: controller.signal,
    });
    const [, serverSide] = InMemoryTransport.createLinkedPair();
    let transportStarted = false;
    const origStart = serverSide.start.bind(serverSide);
    serverSide.start = async () => {
      transportStarted = true;
      await origStart();
    };

    const connectPromise = server.connect(serverSide);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(listeners.size, 1);

    await server.close();
    assert.equal(listeners.size, 0);

    resolveList([{ path: path.resolve("/repos/alpha"), label: "alpha" }]);
    await assert.rejects(() => connectPromise, /closed or aborted/);
    assert.equal(transportStarted, false);
    assert.equal(listeners.size, 0);
  }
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
    assert.deepEqual(dollarPrompt.result, {
      title: `Allow ${dollarProduct} to move this session to ${dollarWorkspaceName}?`,
    });

    for (const protoLocale of ["constructor", "toString", "valueOf", "hasOwnProperty-xx"]) {
      assert.equal(resolveSpiritLocale(protoLocale), "en-US");
      const fallbackPrompt = await harness.request(SPIRIT_ACCESS_RESOLVE_METHOD, {
        name: MOVE_WORKSPACE_TOOL_NAME,
        arguments: { workspace: dollarWorkspace },
        locale: protoLocale,
        _meta: sessionMeta,
      });
      assert.deepEqual(fallbackPrompt.result, {
        title: `Allow ${dollarProduct} to move this session to ${dollarWorkspaceName}?`,
      });
    }

    assert.equal(
      formatMoveWorkspaceApproval("en-US", dollarProduct, { kind: "none" }),
      `Allow ${dollarProduct} to move this session to No Workspace?`,
    );
  } finally {
    await harness.close();
  }
});

test("normalizeWorkspacePathKey preserves platform case semantics and root paths", () => {
  // Linux preserves case sensitivity and POSIX root "/".
  assert.equal(normalizeWorkspacePathKey("/", "linux"), "/");
  assert.equal(normalizeWorkspacePathKey("///", "linux"), "/");
  assert.notEqual(
    normalizeWorkspacePathKey("/repos/Alpha", "linux"),
    normalizeWorkspacePathKey("/repos/alpha", "linux"),
  );
  assert.equal(normalizeWorkspacePathKey("/repos/Alpha/", "linux"), "/repos/Alpha");

  // macOS folds case and preserves POSIX root "/".
  assert.equal(normalizeWorkspacePathKey("/", "darwin"), "/");
  assert.equal(
    normalizeWorkspacePathKey("/repos/Alpha", "darwin"),
    normalizeWorkspacePathKey("/repos/alpha", "darwin"),
  );

  // Windows folds case and preserves drive roots ("c:/").
  assert.equal(normalizeWorkspacePathKey("C:\\", "win32"), "c:/");
  assert.equal(normalizeWorkspacePathKey("C:/", "win32"), "c:/");
  assert.equal(normalizeWorkspacePathKey("c:\\\\", "win32"), "c:/");
  assert.equal(
    normalizeWorkspacePathKey("C:\\Repos\\Alpha\\", "win32"),
    normalizeWorkspacePathKey("c:/repos/alpha", "win32"),
  );
});
