#!/usr/bin/env node

import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { AuthState } from "./auth/auth-state.js";
import { SpiritAcpAgent } from "./acp-agent.js";
import { loadBaseConfig } from "./config.js";
import { AcpDaemonConnection } from "./daemon-client.js";

// Redirect console.log → stderr to prevent polluting the ndJSON stdout stream.
console.log = (...args: unknown[]) => {
  console.error(...args);
};

process.on("uncaughtException", (err) => {
  console.error("[acp-server] Uncaught exception:", err);
});
process.on("unhandledRejection", (reason) => {
  console.error("[acp-server] Unhandled rejection:", reason);
});

async function main(): Promise<void> {
  if (process.argv.includes("--setup")) {
    const { runSetup } = await import("./setup/run-setup.js");
    await runSetup();
    return;
  }

  const config = loadBaseConfig();
  const daemon = new AcpDaemonConnection({
    dataDir: config.spiritDataDir,
    workspaceRoot: config.workspaceRoot,
  });
  // Do not block AgentSideConnection / ACP initialize on daemon spawn or provider inspection.
  // Daemon `session.create({ requireConfiguredModel: true })` enforces credentials and maps
  // missing/unavailable provider setup to `authRequired`; explicit logout clears `authState`.
  const authState = new AuthState(true);

  const output = Writable.toWeb(process.stdout);
  const input = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
  const stream = acp.ndJsonStream(output, input);

  let agent: SpiritAcpAgent | undefined;
  const connection = new acp.AgentSideConnection((conn) => {
    agent = new SpiritAcpAgent(conn, config, authState, daemon);
    return agent;
  }, stream);

  // Pre-warm the daemon connection in the background after listeners are wired so daemon
  // discovery/handshake overlaps with editor startup without blocking `initialize`.
  void daemon.ensureConnected().catch(() => {});
  let shutdown: Promise<void> | undefined;
  const stop = () =>
    (shutdown ??= (agent?.shutdown() ?? Promise.resolve()).finally(() => daemon.close()));
  const onSignal = () => {
    void stop()
      .catch((error: unknown) => {
        console.error("[acp-server] Shutdown failed:", error);
        process.exitCode = 1;
      })
      .finally(() => process.exit(process.exitCode ?? 0));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await connection.closed;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await stop();
  }
  // Exit explicitly once the ACP stdio stream closes so a background daemon pre-warm
  // (`connectOrSpawnServer` polling) cannot keep the event loop alive on immediate EOF.
  process.exit(process.exitCode ?? 0);
}

main().catch((err) => {
  console.error("[acp-server] Fatal error:", err);
  process.exitCode = 1;
});
