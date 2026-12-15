import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";

import { product } from "@spiritagent/product";
import { collectEnabledExtensionInstructionContributions } from "./extension-contributions.js";
import { createHostExtensionManager } from "./extensions.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function installTestExtension(
  manager: ReturnType<typeof createHostExtensionManager>,
  options: {
    name: string;
    requestedCapabilities: string[];
    mcpTransport?: "extension" | "stdio";
    mainCode: string;
  },
) {
  const stageDir = createTempDir(`spirit-ext-${options.name}-`);
  mkdirSync(path.join(stageDir, ".spirit"), { recursive: true });
  writeFileSync(
    path.join(stageDir, "package.json"),
    JSON.stringify({
      name: `@test/${options.name}`,
      version: "1.0.0",
      type: "module",
      main: "index.mjs",
    }),
    "utf8",
  );
  writeFileSync(path.join(stageDir, "index.mjs"), options.mainCode, "utf8");
  const transport = options.mcpTransport ?? "extension";
  if (options.requestedCapabilities.includes("mcp")) {
    writeFileSync(
      path.join(stageDir, "mcp.json"),
      JSON.stringify({
        servers: {
          [options.name]: {
            transport:
              transport === "extension"
                ? { type: "extension" }
                : { type: "stdio", command: "node", args: ["-v"] },
          },
        },
      }),
      "utf8",
    );
  }
  writeFileSync(
    path.join(stageDir, ".spirit", "extension.json"),
    JSON.stringify({
      schemaVersion: 1,
      sourceId: "personal",
      name: options.name,
      version: "1.0.0",
      defaultLocale: "en-US",
      messages: {
        "en-US": {
          displayName: options.name,
          description: "Test extension.",
          mcpDisplayName: options.name,
        },
      },
      displayName: { message: "displayName" },
      description: { message: "description" },
      manifest: {
        supportedHosts: ["desktop", "cli"],
        requestedCapabilities: options.requestedCapabilities,
        ...(options.requestedCapabilities.includes("mcp")
          ? {
              contributes: {
                mcp: [
                  {
                    name: options.name,
                    displayName: { message: "mcpDisplayName" },
                    transport,
                  },
                ],
              },
            }
          : {}),
      },
    }),
    "utf8",
  );
  return manager.installPreparedDirectory({ preparedDirectoryPath: stageDir });
}

test("gates host.workspaces and host.sessions by requestedCapabilities and injects product + live locale", async () => {
  const spiritDataDir = createTempDir("spirit-ext-cap-data-");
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

    // Live locale getter reflects updates without reactivating.
    currentLocale = "ja";
    const secondSnap = await authServer.inspect();
    assert.equal(secondSnap.activateLocale, "ja");
    assert.equal(secondSnap.mcpLocale, "ja");

    // Undeclared capabilities fail cleanly on call.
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

    // Ownership sessionContext flag is set ONLY for extension-transport servers declaring "sessions".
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
  const spiritDataDir = createTempDir("spirit-ext-strip-for-ext-");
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
