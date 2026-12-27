import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import {
  isCallToolResult,
  Server,
  WebStandardStreamableHTTPServerTransport,
  type Tool,
} from "@modelcontextprotocol/server";
import {
  createToolExecutionTextOutput,
  resolveDescribedApprovalGate,
  TOOL_CALL_TOOL_NAME,
  type HarnessContext,
  type JsonValue,
  type ToolExecutionOutput,
} from "@spiritagent/agent-core";
import {
  buildRuntimeToolExecution,
  type HostToolExecutorProxy,
} from "@spiritagent/agent-core/host-bridge";
import type { HarnessTool } from "@spiritagent/provider";

type Executor = Pick<
  HostToolExecutorProxy,
  | "discoverModelMcpTools"
  | "modelMcpTools"
  | "modelMcpCatalog"
  | "readModelMcpResource"
  | "getModelMcpPrompt"
  | "requestFromMcpCall"
  | "attachRequestMetadata"
  | "authorize"
  | "describeApproval"
  | "rememberApproval"
  | "execute"
>;
type Entry = ReturnType<Executor["modelMcpTools"]>[number];
interface HarnessMcpOptions {
  toolExecutor: Executor;
  signal: AbortSignal;
  emit: HarnessContext<JsonValue>["emit"];
  preToolUse: HarnessContext<JsonValue>["preToolUse"];
  postToolUse: HarnessContext<JsonValue>["postToolUse"];
  approve: HarnessContext<JsonValue>["approve"];
}
interface Route {
  name: string;
  server: string;
  key: Buffer;
  tools: Map<string, Entry>;
  resources: Set<string>;
  prompts: Set<string>;
}

function describeTool(entry: Entry): Tool {
  const schema = entry.inputSchema;
  return {
    name: entry.toolName,
    description: entry.description,
    ...(entry.title ? { title: entry.title } : {}),
    ...(entry.annotations ? { annotations: entry.annotations } : {}),
    inputSchema: {
      ...(schema && typeof schema === "object" && !Array.isArray(schema) ? schema : {}),
      type: "object",
    },
  };
}

function failureOutput(error: unknown) {
  return createToolExecutionTextOutput(error instanceof Error ? error.message : "MCP call failed.");
}

/** Never accept session, provider, call token or access metadata from the peer. */
async function invoke<T>(
  { toolExecutor, preToolUse, postToolUse, approve, emit }: HarnessMcpOptions,
  signal: AbortSignal,
  operation: {
    toolName: string;
    available(): boolean;
    execute(
      request: JsonValue,
    ): Promise<{ result: T; output: ToolExecutionOutput; failed?: boolean }>;
  } & (
    | { args: Record<string, unknown>; parse(input: Record<string, unknown>): Promise<JsonValue> }
    | { args: Record<string, JsonValue>; parse?: never }
  ),
) {
  const { toolName, args } = operation;
  const assertAvailable = () => {
    signal.throwIfAborted();
    if (!operation.available()) throw new Error("MCP item unavailable. Retry on the next turn.");
  };
  assertAvailable();
  const toolCallId = randomUUID();
  const attach = (request: JsonValue) =>
    toolExecutor.attachRequestMetadata(request, { toolCallId, toolName, signal });
  const parse = async (input: Record<string, unknown>) => {
    // Native reads are bound to the target and arguments requested by the client.
    if (!operation.parse) throw new Error("Cannot apply updated input to an MCP read.");
    return attach(await operation.parse(input));
  };
  const request = operation.parse ? await parse(args) : attach(operation.args);
  signal.throwIfAborted();
  // The ID on the card must also own any subagent created by this call.
  const call = { toolCallId, toolName, request };
  emit({ kind: "tool-call-started", ...call });
  try {
    const hookCall = { id: toolCallId, name: toolName, argumentsJson: JSON.stringify(args) };
    const preGate = await preToolUse(hookCall, request, parse);
    if (preGate.kind === "denied")
      throw new Error(preGate.error.agentMessage ?? preGate.error.message);
    call.request = preGate.request;
    assertAvailable();
    const decision = await toolExecutor.authorize(call.request);
    const gate = await resolveDescribedApprovalGate(toolExecutor, preGate, decision);
    signal.throwIfAborted();
    if (gate?.kind === "denied") throw new Error(gate.reason);
    if (decision.kind === "need-questions") throw new Error("Unexpected MCP questions.");
    if (gate?.kind === "needs-approval") {
      const { prompt, rememberTarget } = gate.gate;
      const reply = await approve(
        { ...call, prompt, ...(rememberTarget ? { rememberTarget } : {}) },
        signal,
      );
      if (reply.kind !== "allow") throw new Error(reply.resultText ?? "MCP request rejected.");
      assertAvailable();
      if (rememberTarget && reply.remember)
        await toolExecutor.rememberApproval(rememberTarget, reply.remember);
    }
    assertAvailable();
    const startedAt = Date.now();
    const complete = (output: ToolExecutionOutput, failed: boolean) =>
      postToolUse(hookCall, preGate, output, Math.max(0, Date.now() - startedAt), failed);
    let response;
    try {
      response = await operation.execute(call.request);
      if (!operation.parse) assertAvailable();
    } catch (error) {
      await complete(failureOutput(error), true);
      throw error;
    }
    const { result, output, failed = false } = response;
    await complete(output, failed);
    if (!operation.parse) assertAvailable();
    emit({
      kind: "tool-execution-finished",
      execution: buildRuntimeToolExecution({ ...call, failed, output }),
    });
    return result;
  } catch (error) {
    const output = failureOutput(error);
    emit({
      kind: "tool-execution-finished",
      execution: buildRuntimeToolExecution({ ...call, output, failed: true }),
    });
    throw error;
  }
}

// The peer receives the full MCP response. History and hooks need bounded text evidence.
function summarizeMcp(result: unknown): string {
  const text = JSON.stringify(result, function (key, value: unknown) {
    if (typeof value !== "string") return value;
    if (key === "blob" && typeof this.uri === "string") return "[binary resource]";
    if (key === "data" && (this.type === "image" || this.type === "audio")) return "[media]";
    return value;
  });
  const previewLimit = 16_384;
  return text.length <= previewLimit
    ? text
    : JSON.stringify({ preview: text.slice(0, previewLimit), truncated: true });
}

async function executeTool(executor: Executor, request: JsonValue) {
  const output = await executor.execute(request);
  const result: unknown = JSON.parse(output.summaryText);
  if (!isCallToolResult(result)) throw new Error("Invalid MCP tool result.");
  const visible = {
    content: result.content,
    ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
    ...(result.isError ? { isError: true } : {}),
  };
  return {
    result: visible,
    failed: !!result.isError,
    output: { ...output, summaryText: summarizeMcp(visible) },
  };
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  options: HarnessMcpOptions,
  route: Route,
) {
  const lost = new AbortController();
  response.once("close", () => lost.abort());
  const signal = AbortSignal.any([options.signal, lost.signal]);
  const executor = options.toolExecutor;
  const server = new Server(
    { name: route.name, version: "1.0.0" },
    {
      capabilities: {
        ...(route.tools.size ? { tools: {} } : {}),
        ...(route.resources.size ? { resources: {} } : {}),
        ...(route.prompts.size ? { prompts: {} } : {}),
      },
    },
  );
  if (route.resources.size) {
    const resources = () =>
      (executor.modelMcpCatalog().resources.get(route.server) ?? []).filter((entry) =>
        route.resources.has(entry.uri),
      );
    server.setRequestHandler("resources/list", async () => ({
      resources: resources().map(({ mimeTypes, ...resource }) => ({
        ...resource,
        ...(mimeTypes?.length === 1 ? { mimeType: mimeTypes[0]! } : {}),
      })),
    }));
    server.setRequestHandler("resources/read", async ({ params: { uri } }) => {
      const args = { kind: "fetchMcpResource", server: route.server, uri };
      const available = () => resources().some((entry) => entry.uri === uri);
      return invoke(options, signal, {
        toolName: "fetch_mcp_resource",
        args,
        available,
        async execute() {
          const { contents } = await executor.readModelMcpResource(route.server, uri, signal);
          const result = { contents };
          return { result, output: createToolExecutionTextOutput(summarizeMcp(result)) };
        },
      });
    });
  }
  if (route.prompts.size) {
    const prompts = () =>
      (executor.modelMcpCatalog().prompts.get(route.server) ?? []).filter((entry) =>
        route.prompts.has(entry.name),
      );
    server.setRequestHandler("prompts/list", async () => ({ prompts: prompts() }));
    server.setRequestHandler("prompts/get", async ({ params: { name, arguments: values } }) => {
      const args = {
        kind: "getMcpPrompt",
        server: route.server,
        name,
        ...(values ? { arguments: values } : {}),
      };
      const available = () => prompts().some((entry) => entry.name === name);
      return invoke(options, signal, {
        toolName: "get_mcp_prompt",
        args,
        available,
        async execute() {
          const { description, messages } = await executor.getModelMcpPrompt(
            route.server,
            name,
            values,
            signal,
          );
          const result = { messages, ...(description !== undefined ? { description } : {}) };
          return { result, output: createToolExecutionTextOutput(summarizeMcp(result)) };
        },
      });
    });
  }
  if (route.tools.size) {
    server.setRequestHandler("tools/list", async () => {
      const active = new Set(executor.modelMcpTools());
      return {
        tools: Array.from(route.tools.values())
          .filter((entry) => active.has(entry))
          .map(describeTool),
      };
    });
    server.setRequestHandler("tools/call", async ({ params }) => {
      const entry = route.tools.get(params.name);
      try {
        if (!entry) throw new Error("Unknown MCP tool.");
        return await invoke(options, signal, {
          toolName: TOOL_CALL_TOOL_NAME,
          args: params.arguments ?? {},
          available: () => executor.modelMcpTools().includes(entry),
          parse: (input) => executor.requestFromMcpCall(entry.server, entry.toolName, input),
          execute: (request) => executeTool(executor, request),
        });
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: error instanceof Error ? error.message : "MCP call failed.",
            },
          ],
        };
      }
    });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const headers = new Headers();
    for (const key of [
      "accept",
      "content-type",
      "content-length",
      "mcp-protocol-version",
      "mcp-method",
      "mcp-name",
    ]) {
      const value = request.headers[key];
      if (typeof value === "string") headers.set(key, value);
    }
    const init = {
      method: "POST",
      headers,
      body: Readable.toWeb(request) as ReadableStream<Uint8Array>,
      duplex: "half" as const,
      signal,
    };
    const result = await transport.handleRequest(new Request(origin, init));
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } finally {
    await server.close();
  }
}

/** One short-lived loopback listener per turn. Each server gets a distinct bearer
 * so a client configured for one cannot select a different MCP server by path. */
export async function createHarnessMcp(input: HarnessMcpOptions) {
  const routes = new Map<string, Route>();
  const groups = new Map<string, Entry[]>();
  for (const tool of await input.toolExecutor.discoverModelMcpTools(input.signal)) {
    const list = groups.get(tool.server) ?? [];
    list.push(tool);
    groups.set(tool.server, list);
  }
  const { resources, prompts } = input.toolExecutor.modelMcpCatalog();
  for (const server of [...resources.keys(), ...prompts.keys()]) {
    if (!groups.has(server)) groups.set(server, []);
  }
  const names = new Set<string>();
  for (const [server, tools] of groups) {
    const base = server.replace(/[^a-zA-Z0-9_-]/g, "_");
    let name = base;
    for (let i = 2; names.has(name); i++) name = `${base}_${i}`;
    names.add(name);
    routes.set(`/mcp/${encodeURIComponent(name)}`, {
      name,
      server,
      key: Buffer.from(`Bearer ${randomBytes(32).toString("base64url")}`),
      tools: new Map(tools.map((entry) => [entry.toolName, entry])),
      resources: new Set(resources.get(server)?.map((entry) => entry.uri)),
      prompts: new Set(prompts.get(server)?.map((entry) => entry.name)),
    });
  }
  input.signal.throwIfAborted();
  // Only suppress the provider's duplicate display events for calls routed here.
  function handles(tool: HarnessTool): boolean {
    const mcp = tool.operation.kind === "external" && tool.operation.mcp;
    return !!(mcp && routes.get(`/mcp/${encodeURIComponent(mcp.server)}`)?.tools.has(mcp.tool));
  }
  if (!routes.size) return { servers: [], handles, dispose: async () => {} };
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal]);
  const options: HarnessMcpOptions = {
    ...input,
    signal,
    emit(event) {
      // An in-flight tool may finish after the provider has already ended this turn.
      if (!signal.aborted) input.emit(event);
    },
  };
  let host: string;
  const listener = createServer((request, response) => {
    const route = routes.get(request.url ?? "");
    const key = Buffer.from(request.headers.authorization ?? "");
    if (
      !route ||
      options.signal.aborted ||
      request.headers.host !== host ||
      request.headers.origin !== undefined ||
      key.length !== route.key.length ||
      !timingSafeEqual(key, route.key)
    ) {
      response.writeHead(403).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    void serve(request, response, `http://${host}${request.url}`, options, route).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      listener.off("error", reject);
      resolve();
    });
  });
  listener.unref();
  let closing: Promise<void> | undefined;
  function dispose(): Promise<void> {
    if (!closing) {
      input.signal.removeEventListener("abort", onAbort);
      stop.abort();
      closing = new Promise<void>((resolve) => {
        listener.close(() => resolve());
        listener.closeAllConnections();
      });
    }
    return closing;
  }
  function onAbort() {
    void dispose();
  }
  input.signal.addEventListener("abort", onAbort, { once: true });
  const address = listener.address();
  if (!address || typeof address === "string" || input.signal.aborted) {
    await dispose();
    input.signal.throwIfAborted();
    throw new Error("Cannot bind MCP loopback endpoint.");
  }
  host = `127.0.0.1:${address.port}`;
  const servers = Array.from(routes, ([path, route]) => ({
    name: route.name,
    url: `http://${host}${path}`,
    headers: { Authorization: route.key.toString() },
  }));
  return { servers, handles, dispose };
}
