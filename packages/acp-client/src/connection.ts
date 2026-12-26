import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentCapabilities,
  type Client,
  type McpServer,
  type NewSessionResponse,
} from "@agentclientprotocol/sdk";
import { terminateProcessTree } from "@spiritagent/process/process-tree";
import type { HarnessMcpServer } from "@spiritagent/provider";

export interface AcpCommand {
  executable: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

export interface AcpSession extends NewSessionResponse {
  capabilities: AgentCapabilities;
  resumed: boolean;
}

interface ConnectionOptions {
  cwd: string;
  signal: AbortSignal;
  client?: Client;
}

export function withSignal<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export const cancelled = { outcome: { outcome: "cancelled" } } as const;

/** Own one stdio connection. Never inherit the host's stdin or forward potentially sensitive stderr. */
export async function withAcpConnection<T>(
  command: AcpCommand,
  options: ConnectionOptions,
  run: (
    conn: ClientSideConnection,
    init: Awaited<ReturnType<ClientSideConnection["initialize"]>>,
  ) => Promise<T>,
): Promise<T> {
  const { signal, cwd } = options;
  signal.throwIfAborted();
  const isolatedGroup = process.platform !== "win32";
  const child = spawn(command.executable, command.args, {
    cwd,
    env: command.env,
    detached: isolatedGroup,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let closed = false;
  const closing = new Promise<void>((resolve) => {
    child.once("close", () => {
      closed = true;
      resolve();
    });
  });
  const running = () => child.exitCode === null && child.signalCode === null;
  const broken = new AbortController();
  const fail = (error: Error) => broken.abort(error);
  child.on("error", fail);
  // Exit can precede buffered replies. Bound the drain if a descendant holds stdout open.
  child.once("exit", () => {
    const timer = setTimeout(
      () => fail(new Error("ACP connection closed after process exit.")),
      500,
    );
    timer.unref();
    child.once("close", () => clearTimeout(timer));
  });
  child.stdin.on("error", fail);
  try {
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin),
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    const conn = new ClientSideConnection(
      () =>
        options.client ?? {
          async requestPermission() {
            return cancelled;
          },
          async sessionUpdate() {},
        },
      stream,
    );
    const init = await withSignal(
      conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "spirit", version: "1.0.0" },
      }),
      AbortSignal.any([signal, broken.signal, AbortSignal.timeout(30_000)]),
    );
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw new Error("Unsupported ACP protocol version.");
    return await withSignal(run(conn, init), broken.signal);
  } finally {
    if (signal.aborted) await terminateProcessTree(child);
    child.stdin.end();
    if (!signal.aborted && running()) {
      child.kill("SIGTERM");
      await Promise.race([closing, delay(1500, undefined, { ref: false })]);
    }
    if (!closed) {
      if (running()) child.kill("SIGKILL");
      // A descendant can retain the CLI's stdio even after the CLI exits.
      child.stdin.destroy();
      child.stdout.destroy();
      await Promise.race([closing, delay(250, undefined, { ref: false })]);
    }
  }
}

export interface SessionOptions extends ConnectionOptions {
  resumeId?: string;
  servers?: readonly HarnessMcpServer[];
  canLoadOnResumeError?: (error: RequestError, sessionId: string) => boolean;
}

async function open(
  conn: ClientSideConnection,
  capabilities: AgentCapabilities,
  options: SessionOptions,
): Promise<AcpSession> {
  if (options.servers?.length && !capabilities.mcpCapabilities?.http) {
    throw new Error("The agent cannot connect to session HTTP MCP servers.");
  }
  const mcpServers: McpServer[] = (options.servers ?? []).map(({ name, url, headers }) => ({
    type: "http",
    name,
    url,
    headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
  }));
  const base = { cwd: options.cwd, mcpServers };
  const sessionId = options.resumeId;
  if (sessionId && (capabilities.sessionCapabilities?.resume || capabilities.loadSession)) {
    try {
      const params = { ...base, sessionId };
      // A load replays history. The client ignores those notifications until prompt starts.
      const resumed = capabilities.sessionCapabilities?.resume
        ? await conn.resumeSession(params).catch((error: unknown) => {
            if (
              !capabilities.loadSession ||
              !(error instanceof RequestError) ||
              !options.canLoadOnResumeError?.(error, sessionId)
            )
              throw error;
            options.signal.throwIfAborted();
            return conn.loadSession(params);
          })
        : await conn.loadSession(params);
      return { ...resumed, sessionId, resumed: true, capabilities };
    } catch (error) {
      // Only a definite missing session, before prompt submission, can be safely rebuilt.
      if (
        !(error instanceof RequestError) ||
        error.code !== -32002 ||
        (error.message !== "Session not found" &&
          error.message !== `Session not found: ${sessionId}`)
      )
        throw error;
      options.signal.throwIfAborted();
    }
  }
  return { ...(await conn.newSession(base)), resumed: false, capabilities };
}

/** A fresh connection binds new per-turn MCP grants even on native resume. */
export function withAcpSession<T>(
  command: AcpCommand,
  options: SessionOptions,
  run: (conn: ClientSideConnection, session: AcpSession) => Promise<T>,
): Promise<T> {
  return withAcpConnection(command, options, async (conn, init) => {
    const session = await withSignal(
      open(conn, init.agentCapabilities ?? {}, options),
      AbortSignal.any([options.signal, AbortSignal.timeout(45_000)]),
    );
    try {
      options.signal.throwIfAborted();
      return await run(conn, session);
    } finally {
      if (session.capabilities.sessionCapabilities?.close && !conn.signal.aborted) {
        await withSignal(
          conn.closeSession({ sessionId: session.sessionId }),
          AbortSignal.timeout(1500),
        ).catch(() => undefined);
      }
    }
  });
}
