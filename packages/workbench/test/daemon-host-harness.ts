import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { startDaemon } from "@spiritagent/server/daemon";
import {
  closeSharedDesktopServerClient,
  sharedDesktopServerClient,
} from "@spiritagent/sessions/host/remote-runtime";
import { setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";

import { DesktopHostService } from "../src/host/service.js";

let nextToolCallNumber = 0;

export interface ScriptedToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ScriptedModelReply {
  text?: string;
  tools?: ScriptedToolCall[];
}

export interface ScriptedModelRequest {
  stream?: boolean;
  messages: Array<{ role: string; content: unknown }>;
  [key: string]: unknown;
}

export interface DaemonHostHarnessOptions {
  model?: (
    request: ScriptedModelRequest,
    index: number,
  ) => ScriptedModelReply | Promise<ScriptedModelReply>;
}

export interface DaemonHostHarness {
  root: string;
  dataDir: string;
  workspaceRoot: string;
  modelRequests: ScriptedModelRequest[];
  modelRequestUrls: string[];
  rpcCalls: Array<{ method: string; params: unknown }>;
  model: (
    request: ScriptedModelRequest,
    index: number,
  ) => ScriptedModelReply | Promise<ScriptedModelReply>;
  title: string;
  daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  service: DesktopHostService;
  client: Awaited<ReturnType<typeof sharedDesktopServerClient>>;
  snapshot: Awaited<ReturnType<DesktopHostService["bootstrap"]>>;
  restart: () => Promise<DesktopHostService>;
  rpc: (method: string, since?: number) => Array<{ method: string; params: any }>;
  storedSessions: () => Array<{ id: string; kind: string; title: string; initialized: number }>;
  bundle: (sessionId: string) => any;
  tick: (sessionId?: string) => Promise<any>;
  settle: (sessionId?: string) => Promise<any>;
  turn: (text: string, sessionId?: string) => Promise<any>;
  close: () => Promise<void>;
}

function modelResponse(reply: ScriptedModelReply): Response {
  const tools = reply.tools ?? [];
  const delta = tools.length
    ? {
        tool_calls: tools.map((tool, index) => ({
          index,
          id: tool.id ?? `call-${tool.name}-${(nextToolCallNumber += 1)}`,
          type: "function",
          function: { name: tool.name, arguments: JSON.stringify(tool.arguments) },
        })),
      }
    : { content: reply.text ?? "" };
  const chunk = {
    id: "fixture-completion",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: tools.length ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

/**
 * A Workbench host talking to a real daemon that runs in this process on a temp data dir.
 * The model is scripted: `model(request, index)` returns `{ text }` or `{ tools }`; by default
 * every request is answered with "ok". Nothing here leaves the loopback interface.
 */
export async function startDaemonHost(
  options: DaemonHostHarnessOptions = {},
): Promise<DaemonHostHarness> {
  // The daemon puts a local IPC socket under the data dir, which bounds the path length.
  const root = mkdtempSync(path.join(tmpdir(), "dh-"));
  const dataDir = path.join(root, "d");
  const workspaceRoot = path.join(root, "w");
  mkdirSync(dataDir);
  mkdirSync(workspaceRoot);
  writeFileSync(
    path.join(dataDir, "config.json"),
    JSON.stringify({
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
    }),
  );

  const harness = {
    root,
    dataDir,
    workspaceRoot,
    /** Every model request, in order. */
    modelRequests: [] as ScriptedModelRequest[],
    /** URL of every streaming model request, in order. */
    modelRequestUrls: [] as string[],
    /** Every RPC the Workbench sent to the daemon, in order. */
    rpcCalls: [] as Array<{ method: string; params: any }>,
    model: options.model ?? (() => ({ text: "ok" })),
    /** Title the model generates for a session; empty keeps the seeded one. */
    title: "",
    daemon: undefined as Awaited<ReturnType<typeof startDaemon>> | undefined,
    service: undefined as unknown as DesktopHostService,
    client: undefined as unknown as Awaited<ReturnType<typeof sharedDesktopServerClient>>,
    snapshot: undefined as unknown as Awaited<ReturnType<DesktopHostService["bootstrap"]>>,
  } as DaemonHostHarness;

  setSpiritDataDirOverride(dataDir);
  setLlmFetchTransportOverrideForTests(async (url, init) => {
    const request = JSON.parse(String(init?.body)) as ScriptedModelRequest;
    if (request.stream !== true) {
      // The only non-streaming request is the one that names a session. An empty answer keeps
      // the title the daemon derived from the first message.
      return Response.json({
        id: "fixture-title",
        object: "chat.completion",
        created: 0,
        model: "fixture-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify({ title: harness.title }) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }
    harness.modelRequests.push(request);
    harness.modelRequestUrls.push(String(url));
    return modelResponse(await harness.model(request, harness.modelRequests.length - 1));
  });

  async function startDaemonProcess() {
    harness.daemon = await startDaemon({
      dataDir,
      version: "0.0.0-test",
      port: 0,
      log: () => {},
      idleExitGraceMs: null,
    });
  }

  async function startService() {
    const client = await sharedDesktopServerClient(dataDir);
    const call = client.call.bind(client);
    client.call = ((method: string, params?: unknown) => {
      harness.rpcCalls.push({ method, params });
      return call(method, params);
    }) as typeof client.call;
    harness.client = client;
    const service = new DesktopHostService();
    // Startup side work that is not about sessions; some of it would reach the network.
    const controllers = (service as any).controllers;
    controllers.extensionsMcp.scheduleExtensionWarmup = () => {};
    controllers.automationsTasks.startDreamCollectorMonitorIfNeeded = () => {};
    controllers.automationsTasks.startAutomationSchedulerMonitorIfNeeded = () => {};
    harness.service = service;
    harness.snapshot = await service.bootstrap({ workspaceRoot, workspaceBinding: "project" });
    return service;
  }

  async function stopService() {
    const service = harness.service as DesktopHostService | undefined;
    harness.service = undefined as unknown as DesktopHostService;
    await service?.shutdown();
    await closeSharedDesktopServerClient();
  }

  /** Stops the Workbench and the daemon, then starts both again on the same data dir. */
  harness.restart = async () => {
    await stopService();
    await harness.daemon?.close();
    await startDaemonProcess();
    return startService();
  };

  /** RPCs of one method sent since `since` (an index into `rpcCalls`). */
  harness.rpc = (method, since = 0) =>
    harness.rpcCalls.slice(since).filter((entry) => entry.method === method);

  /** Session rows in the daemon's database, drafts included. */
  harness.storedSessions = () => {
    const database = new DatabaseSync(path.join(dataDir, "sessions.db"), { readOnly: true });
    try {
      return database
        .prepare("SELECT id, kind, title, initialized FROM sessions ORDER BY rowid")
        .all()
        .map((row) => ({
          ...(row as { id: string; kind: string; title: string; initialized: number }),
        }));
    } finally {
      database.close();
    }
  };

  /** The registry's bundle of a session the Workbench has loaded. */
  harness.bundle = (sessionId) => (harness.service as any).sessionRegistry.get(sessionId);

  /** Runs the Workbench's periodic tick for one session: projection, then persistence. */
  harness.tick = async (sessionId) => {
    const service = harness.service as any;
    const bundle = sessionId ? harness.bundle(sessionId) : service.sessionRegistry.getActive();
    await service.runSerialized(async () => {
      await service.controllers.conversation.tickSession(bundle);
      await service.controllers.runtime.persistSessionBundle(bundle);
    }, "test-tick");
    return bundle;
  };

  /** Ticks until the session's turn has finished and its timeline is stored in the daemon. */
  harness.settle = async (sessionId) => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const bundle = await harness.tick(sessionId);
      const runtime = bundle.runtime;
      if (
        runtime &&
        !runtime.isBusy() &&
        !runtime.needsProjection() &&
        bundle.queuedUserTurns.length === 0
      ) {
        await harness.tick(sessionId);
        await runtime.timelinePushesSettled();
        return bundle;
      }
      if (Date.now() > deadline) {
        throw new Error("The session did not settle in time.");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  /** Submits a user turn in the active (or the named) session and waits until it settled. */
  harness.turn = async (text, sessionId) => {
    await harness.service.submitUserTurn({
      text,
      ...(sessionId ? { sessionId } : {}),
    });
    return harness.settle(sessionId);
  };

  harness.close = async () => {
    try {
      await stopService();
      await harness.daemon?.close();
    } finally {
      setLlmFetchTransportOverrideForTests(undefined);
      setSpiritDataDirOverride(undefined);
      rmSync(root, { recursive: true, force: true });
    }
  };

  try {
    await startDaemonProcess();
    await startService();
  } catch (error) {
    await harness.close().catch(() => {});
    throw error;
  }
  return harness;
}
