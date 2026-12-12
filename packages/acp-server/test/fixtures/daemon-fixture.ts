import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { ServerRpcClient } from "@spiritagent/server/client";
import { startDaemon, type RunningDaemon } from "@spiritagent/server/daemon";

import { AcpDaemonConnection } from "../../src/daemon-client.js";
import type { AcpServerConfig } from "../../src/types.js";

export interface DaemonTestFixture {
  root: string;
  config: AcpServerConfig;
  daemon: RunningDaemon;
  createConnection(clientId?: string): AcpDaemonConnection;
  dispose(): Promise<void>;
}

/**
 * Starts a real in-process Spirit Server daemon against a temp dataDir + workspace
 * and exposes `AcpDaemonConnection` factories wired to its loopback WebSocket port.
 */
export async function createDaemonTestFixture(options?: {
  configJson?: Record<string, unknown> | null;
}): Promise<DaemonTestFixture> {
  // Short prefix keeps Unix domain socket paths for background task owners well under OS limits.
  const root = await mkdtemp(path.join(tmpdir(), "ac-"));
  const spiritDataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  await Promise.all([
    mkdir(spiritDataDir, { recursive: true }),
    mkdir(workspaceRoot, { recursive: true }),
  ]);

  const configJson =
    options?.configJson === undefined
      ? {
          schemaVersion: 1,
          providers: [
            {
              id: "fixture",
              extensionId: "built-in/custom",
              provider: "custom",
              config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
              credentials: { apiKey: { value: "fixture-key" } },
              manualModels: [{ name: "fixture-model" }],
            },
          ],
          activeModel: { providerId: "fixture", name: "fixture-model" },
        }
      : options.configJson;

  if (configJson !== null) {
    await writeFile(
      path.join(spiritDataDir, "config.json"),
      JSON.stringify(configJson, null, 2),
      "utf8",
    );
  }

  const daemon = await startDaemon({
    dataDir: spiritDataDir,
    version: "0.0.0-test",
    port: 0,
    log: () => {},
    idleExitGraceMs: null,
  });

  const token = (await readFile(path.join(spiritDataDir, "server.token"), "utf8")).trim();
  const openConnections: AcpDaemonConnection[] = [];

  const createConnection = (clientId?: string): AcpDaemonConnection => {
    const conn = new AcpDaemonConnection({
      dataDir: spiritDataDir,
      workspaceRoot,
      ...(clientId ? { clientId } : {}),
      connect: async () => {
        const client = new ServerRpcClient({
          url: `ws://127.0.0.1:${daemon.port}`,
          token,
        });
        await client.connect();
        return client;
      },
    });
    openConnections.push(conn);
    return conn;
  };

  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const conn of openConnections) {
      conn.close();
    }
    await daemon.close();
    await rm(root, { recursive: true, force: true });
  };

  return {
    root,
    config: { spiritDataDir, workspaceRoot },
    daemon,
    createConnection,
    dispose,
  };
}
