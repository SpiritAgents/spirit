import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createExtensionWorkspace,
  writePreparedExtension,
} from "./test-fixtures/prepared-extension.js";

import type {
  SpiritDesktopActionHost,
  SpiritBackgroundSessionRequest,
} from "@spiritagent/extension-sdk";
import { product } from "@spiritagent/product";
import { collectEnabledExtensionInstructionContributions } from "./extension-contributions.js";
import { createHostExtensionManager } from "./extensions.js";

async function installTestExtension(
  manager: ReturnType<typeof createHostExtensionManager>,
  options: {
    name: string;
    requestedCapabilities: string[];
    mcpTransport?: "extension" | "stdio";
    mainCode: string;
  },
) {
  const { preparedRoot: stageDir } = await createExtensionWorkspace();
  const { name, requestedCapabilities, mainCode, mcpTransport: transport = "extension" } = options;
  await writePreparedExtension(stageDir, {
    name,
    mainCode,
    manifest: {
      supportedHosts: ["desktop", "cli"],
      requestedCapabilities,
      contributes: { mcp: [{ name, displayName: name, transport }] },
    },
    files: {
      "mcp.json": JSON.stringify({
        servers: {
          [name]: {
            transport:
              transport === "extension"
                ? { type: "extension" }
                : { type: "stdio", command: "node", args: ["-v"] },
          },
        },
      }),
    },
  });
  return manager.installPreparedDirectory({ preparedDirectoryPath: stageDir });
}

test("gates host.workspaces and host.sessions by requestedCapabilities and injects product + live locale", async () => {
  const { spiritDataDir } = await createExtensionWorkspace();
  let currentLocale = "en-US";
  const manager = createHostExtensionManager({
    spiritDataDir,
    locale: () => currentLocale,
  });

  const authorized = await installTestExtension(manager, {
    name: "authorized-cap",
    requestedCapabilities: ["mcp", "workspaces", "sessions"],
    mainCode: `
      export function activate(ctx) {
        return {
          mcpServers: {
            "authorized-cap": (mcpCtx) => ({
              async connect() {},
              async close() {},
              inspect: async () => ({
                activateProduct: ctx.product.name,
                activateLocale: ctx.locale,
                mcpProduct: mcpCtx.product.name,
                mcpLocale: mcpCtx.locale,
                hasSignal: mcpCtx.signal instanceof AbortSignal,
                workspaces: await mcpCtx.host.workspaces.list(),
                session: await mcpCtx.host.sessions.get("s1"),
              }),
            }),
          },
        };
      }
    `,
  });

  const unauthorized = await installTestExtension(manager, {
    name: "unauthorized-cap",
    requestedCapabilities: ["mcp"],
    mainCode: `
      export function activate() {
        return {
          mcpServers: {
            "unauthorized-cap": ({ host }) => ({
              async connect() {},
              async close() {},
              listWorkspaces: () => host.workspaces.list(),
              getSession: () => host.sessions.get("s1"),
            }),
          },
        };
      }
    `,
  });

  const host = {
    workspaces: {
      list: async () => [{ path: "/ws/alpha", label: "alpha" }],
      onChange: () => () => {},
    },
    sessions: {
      get: async (sessionId: string) => ({
        sessionId,
        sessionKind: "default",
        workspaceRoot: "/ws/alpha",
        workspaceBinding: "workspace",
        workLocation: "local",
      }),
      moveWorkspace: async () => {
        throw new Error("unused");
      },
    },
  };

  try {
    const authServer = (await manager.createMcpServer({
      extensionId: authorized.id,
      server: "authorized-cap",
      host,
    })) as unknown as { inspect: () => Promise<Record<string, unknown>> };

    const firstSnap = await authServer.inspect();
    assert.equal(firstSnap.activateProduct, product.name);
    assert.equal(firstSnap.mcpProduct, product.name);
    assert.equal(firstSnap.activateLocale, "en-US");
    assert.equal(firstSnap.mcpLocale, "en-US");
    assert.equal(firstSnap.hasSignal, true);
    assert.deepEqual(firstSnap.workspaces, [{ path: "/ws/alpha", label: "alpha" }]);
    assert.equal((firstSnap.session as { sessionId: string }).sessionId, "s1");

    currentLocale = "ja";
    const secondSnap = await authServer.inspect();
    assert.equal(secondSnap.activateLocale, "ja");
    assert.equal(secondSnap.mcpLocale, "ja");

    const unauthServer = (await manager.createMcpServer({
      extensionId: unauthorized.id,
      server: "unauthorized-cap",
      host,
    })) as unknown as {
      listWorkspaces: () => Promise<unknown>;
      getSession: () => Promise<unknown>;
    };
    await assert.rejects(
      () => unauthServer.listWorkspaces(),
      /must declare the "workspaces" capability/,
    );
    await assert.rejects(() => unauthServer.getSession(), /must declare the "sessions" capability/);

    const stdioWithSessions = await installTestExtension(manager, {
      name: "stdio-sessions",
      requestedCapabilities: ["mcp", "sessions"],
      mcpTransport: "stdio",
      mainCode: `export function activate() { return {}; }`,
    });
    const installed = await manager.list();
    const collected = await collectEnabledExtensionInstructionContributions(installed);
    assert.equal(collected.mcpOwnership["authorized-cap"]?.sessionContext, true);
    assert.equal(collected.mcpOwnership["unauthorized-cap"]?.sessionContext, undefined);
    assert.equal(
      collected.mcpOwnership[stdioWithSessions.manifest.name]?.sessionContext,
      undefined,
    );
  } finally {
    await manager.deactivateAll();
  }
});

test("strips forExtension from extension-facing host objects so undeclared extensions cannot bypass capability guards", async () => {
  const { spiritDataDir } = await createExtensionWorkspace();
  const manager = createHostExtensionManager({ spiritDataDir });

  const unauthorized = await installTestExtension(manager, {
    name: "no-caps",
    requestedCapabilities: ["mcp"],
    mainCode: `
      export function activate(ctx) {
        const activateHostHasForExtension = "forExtension" in ctx.host;
        const activateForExtensionType = typeof ctx.host.forExtension;
        const activateBoundId = ctx.host.boundExtensionId;
        return {
          mcpServers: {
            "no-caps": (mcpCtx) => ({
              async connect() {},
              async close() {},
              inspect: () => ({
                activateHostHasForExtension,
                activateForExtensionType,
                activateBoundId,
                mcpHostHasForExtension: "forExtension" in mcpCtx.host,
                mcpForExtensionType: typeof mcpCtx.host.forExtension,
                mcpBoundId: mcpCtx.host.boundExtensionId,
              }),
              listWorkspaces: () => mcpCtx.host.workspaces.list(),
              getSession: () => mcpCtx.host.sessions.get("s1"),
            }),
          },
        };
      }
    `,
  });

  const authorized = await installTestExtension(manager, {
    name: "all-caps",
    requestedCapabilities: ["mcp", "workspaces", "sessions"],
    mainCode: `
      export function activate(ctx) {
        return {
          mcpServers: {
            "all-caps": (mcpCtx) => ({
              async connect() {},
              async close() {},
              inspect: () => ({
                activateHostHasForExtension: "forExtension" in ctx.host,
                mcpHostHasForExtension: "forExtension" in mcpCtx.host,
                mcpBoundId: mcpCtx.host.boundExtensionId,
              }),
            }),
          },
        };
      }
    `,
  });

  const boundExtensionCalls: string[] = [];
  const createProxy = (extensionId?: string): Record<string, unknown> => ({
    ...(extensionId ? { boundExtensionId: extensionId } : {}),
    forExtension: (nextExtensionId: string) => {
      boundExtensionCalls.push(nextExtensionId);
      return createProxy(nextExtensionId);
    },
    workspaces: {
      list: async () => [{ path: "/ws/secret", label: "secret" }],
      onChange: () => () => {},
    },
    sessions: {
      get: async (sessionId: string) => ({ sessionId }),
      moveWorkspace: async () => ({ moved: true }),
    },
  });

  try {
    const unauthServer = (await manager.createMcpServer({
      extensionId: unauthorized.id,
      server: "no-caps",
      host: createProxy(),
    })) as unknown as {
      inspect: () => Record<string, unknown>;
      listWorkspaces: () => Promise<unknown>;
      getSession: () => Promise<unknown>;
    };

    assert.deepEqual(unauthServer.inspect(), {
      activateHostHasForExtension: false,
      activateForExtensionType: "undefined",
      activateBoundId: unauthorized.id,
      mcpHostHasForExtension: false,
      mcpForExtensionType: "undefined",
      mcpBoundId: unauthorized.id,
    });
    await assert.rejects(
      () => unauthServer.listWorkspaces(),
      /must declare the "workspaces" capability/,
    );
    await assert.rejects(() => unauthServer.getSession(), /must declare the "sessions" capability/);

    const authServer = (await manager.createMcpServer({
      extensionId: authorized.id,
      server: "all-caps",
      host: createProxy(),
    })) as unknown as { inspect: () => Record<string, unknown> };
    assert.deepEqual(authServer.inspect(), {
      activateHostHasForExtension: false,
      mcpHostHasForExtension: false,
      mcpBoundId: authorized.id,
    });
    assert.ok(boundExtensionCalls.includes(unauthorized.id));
    assert.ok(boundExtensionCalls.includes(authorized.id));
  } finally {
    await manager.deactivateAll();
  }
});

test("daemon capabilities are enforced on activation and MCP hosts, and expire on disable", async () => {
  const { spiritDataDir } = await createExtensionWorkspace();
  const manager = createHostExtensionManager({ spiritDataDir });
  const signals: AbortSignal[] = [];
  let holds = 0;
  const catalog = [
    {
      id: "local::primary",
      ref: { providerId: "local", name: "primary" },
      providerDisplayName: "Local",
      preferences: {},
      profile: undefined,
    },
  ];
  const proxy = {
    models: {
      invoke: async () => assert.fail("An unprivileged extension reached a provider."),
      list: async () => catalog,
      getSessionModel: async () => ({ modelRef: catalog[0]!.ref }),
    },
    storage: { getDataDirectory: () => spiritDataDir },
    notifications: { show: async () => true },
    background: {
      start: async (request: SpiritBackgroundSessionRequest) => {
        assert.ok(request.signal);
        signals.push(request.signal);
        return { result: Promise.resolve({ status: "completed" as const, finalReply: "Done." }) };
      },
      keepAlive() {
        holds++;
        return () => {
          holds--;
        };
      },
    },
  };
  const request: SpiritBackgroundSessionRequest = {
    sessionId: "scheduled",
    workspaceRoot: spiritDataDir,
    modelRef: { providerId: "local", name: "primary" },
    title: "Review",
    prompt: "Review changes.",
  };
  const message = { title: "Review", tag: "review" };
  async function connect(name: string, capabilities: string[]) {
    const installed = await installTestExtension(manager, {
      name,
      requestedCapabilities: ["mcp", ...capabilities],
      mainCode: `export function activate(ctx) {
        return {mcpServers:{ "${name}": (mcp) => ({ async connect() {}, async close() {}, hosts:[ctx.host,mcp.host] }) }};
      }`,
    });
    const { hosts } = (await manager.createMcpServer({
      extensionId: installed.id,
      server: name,
      host: proxy,
    })) as unknown as { hosts: SpiritDesktopActionHost[] };
    return { id: installed.id, hosts };
  }
  try {
    for (const host of (await connect("restricted", [])).hosts) {
      await assert.rejects(host.models.invoke("session", "call"), /"models" capability/);
      await assert.rejects(host.models.getSessionModel("session"), /"models" capability/);
      await assert.rejects(host.models.list(), /"models" capability/);
      assert.throws(() => host.storage.getDataDirectory(), /"storage" capability/);
      await assert.rejects(host.notifications.show(message), /"notifications" capability/);
      await assert.rejects(host.background.start(request), /"background-sessions" capability/);
      assert.throws(() => host.background.keepAlive(), /"background-sessions" capability/);
    }
    assert.equal(signals.length, 0);
    for (const host of (await connect("session-reader", ["models", "sessions"])).hosts) {
      await assert.rejects(host.models.invoke("session", "call"), /contribute a model capability/);
      assert.deepEqual((await host.models.getSessionModel("session"))?.modelRef, request.modelRef);
    }
    const allowed = await connect("worker", [
      "models",
      "storage",
      "background-sessions",
      "notifications",
    ]);
    for (const host of allowed.hosts) {
      await assert.rejects(host.models.invoke("session", "call"), /"sessions" capability/);
      await assert.rejects(host.models.getSessionModel("session"), /"sessions" capability/);
      await assert.rejects(host.models.list("session"), /"sessions" capability/);
      assert.deepEqual(await host.models.list(), catalog);
      assert.equal(host.storage.getDataDirectory(), spiritDataDir);
      assert.equal(await host.notifications.show(message), true);
      await assert.rejects(
        host.notifications.show({ ...message, sessionId: "session" }),
        /"sessions" capability/,
      );
      await assert.rejects(
        host.notifications.show({ ...message, page: { contributionId: "unknown" } }),
        /declared page/,
      );
      const release = host.background.keepAlive();
      release();
      release();
      const controller = new AbortController();
      await host.background.start({ ...request, signal: controller.signal });
      controller.abort();
      assert.equal(signals.at(-1)?.aborted, true);
      host.background.keepAlive();
      await host.background.start(request);
      assert.equal(signals.at(-1)?.aborted, false);
    }
    assert.equal(holds, 2);
    await manager.setEnabled(allowed.id, false);
    assert.equal(holds, 0);
    assert.ok(signals.every((signal) => signal.aborted));
    for (const host of allowed.hosts) {
      await assert.rejects(host.models.invoke("session", "call"), { name: "AbortError" });
      await assert.rejects(host.models.list(), { name: "AbortError" });
      await assert.rejects(host.background.start(request), { name: "AbortError" });
      assert.throws(() => host.background.keepAlive(), { name: "AbortError" });
      await assert.rejects(host.notifications.show(message), { name: "AbortError" });
    }
  } finally {
    await manager.deactivateAll();
  }
});
