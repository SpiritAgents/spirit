import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { ServerRpcClient } from "@spiritagent/server/client";
import { startDaemon, type RunningDaemon } from "@spiritagent/server/daemon";

import { closeSessionStore, createDaemonData } from "../../../server/test/daemon-data.js";
import { AcpDaemonConnection } from "../../src/daemon-client.js";
import type { AcpServerConfig } from "../../src/types.js";

export interface DaemonTestFixture {
  root: string;
  config: AcpServerConfig;
  daemon: RunningDaemon;
  createConnection(clientId?: string): AcpDaemonConnection;
  dispose(): Promise<void>;
}

export async function createDaemonTestFixture(options?: {
  withSpirit?: boolean;
  configJson?: Record<string, unknown> | null;
}): Promise<DaemonTestFixture> {
  const {
    root,
    dataDir: spiritDataDir,
    workspaceRoot,
  } = await createDaemonData(options?.configJson, {
    fullCatalog: options?.configJson !== undefined,
    withSpirit: options?.withSpirit === true,
  });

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
    closeSessionStore(spiritDataDir);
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
