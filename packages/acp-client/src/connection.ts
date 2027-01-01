import { isDeepStrictEqual } from "node:util";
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
  forms?: boolean | undefined;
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
export function withAcpConnection<T>(
  command: AcpCommand,
  options: ConnectionOptions,
  run: (
    conn: ClientSideConnection,
    init: Awaited<ReturnType<ClientSideConnection["initialize"]>>,
  ) => Promise<T>,
): Promise<T> {
  return withTransport(command, options, ({ conn, init, broken }) =>
    withSignal(run(conn, init), broken),
  );
}

async function withTransport<T>(
  command: AcpCommand,
  options: ConnectionOptions,
  run: (transport: Transport) => Promise<T>,
): Promise<T> {
  const transport = await connect(command, options);
  try {
    return await run(transport);
  } catch (error) {
    throw transport.explain(error);
  } finally {
    await transport.close(options.signal.aborted);
  }
}

async function connect(command: AcpCommand, options: ConnectionOptions) {
  const { signal, cwd } = options;
  signal.throwIfAborted();
  const isolatedGroup = process.platform !== "win32";
  const child = spawn(command.executable, command.args, {
    cwd,
    env: command.env,
    detached: isolatedGroup,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  // Stderr may contain credentials, request bodies or workspace text. Only
  // expose fixed diagnostic categories, never provider-controlled bytes.
  let diagnostic: string | undefined;
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    if (/unauthenticated|not signed in|login required|invalid_grant/i.test(text))
      diagnostic = "Check CLI sign-in.";
    else if (/rate limit|quota exceeded|resource_exhausted/i.test(text))
      diagnostic = "Check provider quota.";
    else if (/unknown (?:flag|option|command)|unsupported protocol/i.test(text))
      diagnostic = "Check the installed CLI version.";
  });
  const explain = (error: unknown) => {
    if (!diagnostic || signal.aborted || error instanceof RequestError) return error;
    return new Error("ACP connection failed. " + diagnostic, { cause: error });
  };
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
  child.stderr.on("error", fail);
  const close = async (cancelled: boolean) => {
    // A CLI can exit before a command with independent stdio. On cancellation
    // stop the tree before closing stdin, while Windows can still identify its root.
    if (cancelled) await terminateProcessTree(child);
    child.stdin.end();
    if (!cancelled && running()) {
      child.kill("SIGTERM");
      await Promise.race([closing, delay(1500, undefined, { ref: false })]);
    }
    if (!closed) {
      if (running()) child.kill("SIGKILL");
      // A descendant can retain the CLI's stdio even after the CLI exits.
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      await Promise.race([closing, delay(250, undefined, { ref: false })]);
    }
  };
  let client: Client | undefined;
  try {
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin),
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    const conn = new ClientSideConnection(
      () =>
        options.client ?? {
          async requestPermission(params) {
            return client?.requestPermission(params) ?? cancelled;
          },
          async unstable_createElicitation(params) {
            return client?.unstable_createElicitation?.(params) ?? { action: "cancel" as const };
          },
          async sessionUpdate(params) {
            await client?.sessionUpdate(params);
          },
        },
      stream,
    );
    const init = await withSignal(
      conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: options.forms ? { elicitation: { form: {} } } : {},
        clientInfo: { name: "spirit", version: "1.0.0" },
      }),
      AbortSignal.any([signal, broken.signal, AbortSignal.timeout(30_000)]),
    );
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw new Error("Unsupported ACP protocol version.");
    const failure = AbortSignal.any([broken.signal, conn.signal]);
    return {
      conn,
      init,
      broken: failure,
      // Process exit can precede buffered replies or leave stdout open in a descendant.
      // It invalidates reuse without interrupting the SDK while it drains those replies.
      get reusable() {
        return running() && !failure.aborted;
      },
      child,
      close,
      explain,
      setClient(next?: Client) {
        client = next;
      },
    };
  } catch (error) {
    await close(signal.aborted);
    throw explain(error);
  }
}

export interface SessionOptions extends ConnectionOptions {
  resumeId?: string;
  /** Some agents persist the initial instructions in their native transcript. */
  initialMetaOnly?: boolean;
  sessionMeta?: (capabilities: AgentCapabilities) => Record<string, unknown>;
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
  const base = {
    cwd: options.cwd,
    mcpServers,
  };
  const initial = {
    ...base,
    ...(options.sessionMeta ? { _meta: options.sessionMeta(capabilities) } : {}),
  };
  const sessionId = options.resumeId;
  if (sessionId && (capabilities.sessionCapabilities?.resume || capabilities.loadSession)) {
    try {
      const params = { ...(options.initialMetaOnly ? base : initial), sessionId };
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
  return { ...(await conn.newSession(initial)), resumed: false, capabilities };
}

interface Lease {
  pool: AcpConnectionPool;
  threadId: string;
  lifetime: AbortSignal;
}

type SessionRunner<T> = (conn: ClientSideConnection, session: AcpSession) => Promise<T>;

/** Each turn binds fresh MCP grants. Append-only providers send instructions at creation. */
export function withAcpSession<T>(
  command: AcpCommand,
  options: SessionOptions,
  run: SessionRunner<T>,
  lease?: Lease,
): Promise<T> {
  if (lease) return lease.pool.run(command, options, lease, run);
  return withTransport(
    command,
    options,
    async (transport) => (await runSession(transport, options, run)).result,
  );
}

async function runSession<T>(
  { conn, init, broken }: Transport,
  options: SessionOptions,
  run: SessionRunner<T>,
  keepOpen = false,
) {
  const session = await withSignal(
    open(conn, init.agentCapabilities ?? {}, options),
    AbortSignal.any([options.signal, broken, AbortSignal.timeout(45_000)]),
  );
  options.signal.throwIfAborted();
  let result: T;
  let reusableSessionId: string | undefined;
  try {
    result = await withSignal(run(conn, session), broken);
  } finally {
    // A failed close prevents reuse, but cannot change the outcome of a completed prompt.
    if (keepOpen && session.capabilities.sessionCapabilities?.resume)
      reusableSessionId = session.sessionId;
    else if (session.capabilities.sessionCapabilities?.close && !broken.aborted) {
      reusableSessionId = await withSignal(
        conn.closeSession({ sessionId: session.sessionId }),
        AbortSignal.any([broken, AbortSignal.timeout(1500)]),
      ).then(
        () => session.sessionId,
        () => undefined,
      );
    }
  }
  return { result, reusableSessionId };
}

type Transport = Awaited<ReturnType<typeof connect>>;
interface IdleTransport {
  transport: Transport;
  cwd: string;
  command: AcpCommand;
  sessionId: string;
  forms?: boolean | undefined;
  detach(): void;
}

/** One process never serves two threads. Live resume is opt-in for agents that can rebind grants without closing. */
export class AcpConnectionPool {
  private readonly idle = new Map<string, IdleTransport>();
  private readonly closing = new Set<Promise<void>>();
  private disposed = false;

  constructor(private readonly policy: { liveResume?: boolean; idleMs?: number } = {}) {}

  private release(threadId: string) {
    const entry = this.idle.get(threadId);
    if (entry) {
      entry.detach();
      this.idle.delete(threadId);
    }
    return entry;
  }

  private evict(threadId: string) {
    const entry = this.release(threadId);
    if (!entry) return;
    const task = entry.transport.close(false).finally(() => this.closing.delete(task));
    this.closing.add(task);
  }

  private retain(
    threadId: string,
    lifetime: AbortSignal,
    transport: Transport,
    cwd: string,
    command: AcpCommand,
    sessionId: string,
    forms?: boolean,
  ) {
    this.evict(threadId);
    const expire = () => this.evict(threadId);
    // Keep a short burst of follow-ups warm. Idle workers still own a language server.
    const timer = setTimeout(expire, this.policy.idleMs ?? 15_000);
    timer.unref();
    lifetime.addEventListener("abort", expire, { once: true });
    transport.broken.addEventListener("abort", expire, { once: true });
    transport.child.once("exit", expire);
    this.idle.set(threadId, {
      transport,
      cwd,
      command,
      sessionId,
      forms,
      detach() {
        clearTimeout(timer);
        lifetime.removeEventListener("abort", expire);
        transport.broken.removeEventListener("abort", expire);
        transport.child.off("exit", expire);
      },
    });
    while (this.idle.size > 4) this.evict(this.idle.keys().next().value!);
  }

  async run<T>(
    command: AcpCommand,
    options: SessionOptions,
    { threadId, lifetime }: Lease,
    run: SessionRunner<T>,
  ): Promise<T> {
    lifetime.throwIfAborted();
    options.signal.throwIfAborted();
    if (this.disposed) throw new Error("ACP provider disposed.");
    const entry = this.idle.get(threadId);
    if (
      entry &&
      (entry.sessionId !== options.resumeId ||
        entry.cwd !== options.cwd ||
        entry.forms !== options.forms ||
        !isDeepStrictEqual(entry.command, command) ||
        !entry.transport.reusable)
    )
      this.evict(threadId);
    const transport =
      this.release(threadId)?.transport ??
      (await connect(command, { cwd: options.cwd, signal: options.signal, forms: options.forms }));
    transport.setClient(options.client);
    let sessionId: string | undefined;
    try {
      const { result, reusableSessionId } = await runSession(
        transport,
        options,
        run,
        this.policy.liveResume,
      );
      sessionId = reusableSessionId;
      return result;
    } catch (error) {
      throw transport.explain(error);
    } finally {
      transport.setClient();
      if (
        sessionId &&
        !this.disposed &&
        !options.signal.aborted &&
        !lifetime.aborted &&
        transport.reusable
      ) {
        this.retain(threadId, lifetime, transport, options.cwd, command, sessionId, options.forms);
      } else await transport.close(options.signal.aborted);
    }
  }

  async dispose() {
    this.disposed = true;
    for (const id of this.idle.keys()) this.evict(id);
    await Promise.all(this.closing);
  }
}
