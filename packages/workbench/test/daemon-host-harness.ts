import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { startDaemon } from "@spiritagent/server/daemon";
import {
  closeSharedDesktopServerClient,
  sharedDesktopServerClient,
} from "@spiritagent/sessions/host/remote-runtime";
import { setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";

import { closeSessionStore, createDaemonData } from "../../server/test/daemon-data.js";
import { jsonSchemaResponse, response } from "../../server/test/model-responses.js";
import { DesktopHostService } from "../src/host/service.js";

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

export async function startDaemonHost(
  options: DaemonHostHarnessOptions = {},
): Promise<DaemonHostHarness> {
  const { root, dataDir, workspaceRoot } = await createDaemonData();

  const harness = {
    root,
    dataDir,
    workspaceRoot,
    modelRequests: [] as ScriptedModelRequest[],
    modelRequestUrls: [] as string[],
    rpcCalls: [] as Array<{ method: string; params: any }>,
    model: options.model ?? (() => ({ text: "ok" })),
    title: "",
    daemon: undefined as Awaited<ReturnType<typeof startDaemon>> | undefined,
    service: undefined as unknown as DesktopHostService,
    client: undefined as unknown as Awaited<ReturnType<typeof sharedDesktopServerClient>>,
    snapshot: undefined as unknown as Awaited<ReturnType<DesktopHostService["bootstrap"]>>,
  } as DaemonHostHarness;

  let nextToolCallNumber = 0;
  setSpiritDataDirOverride(dataDir);
  setLlmFetchTransportOverrideForTests(async (url, init) => {
    const request = JSON.parse(String(init?.body)) as ScriptedModelRequest;
    if (request.stream !== true) {
      // An empty title preserves the seed from the first user message.
      return jsonSchemaResponse({ title: harness.title });
    }
    harness.modelRequests.push(request);
    harness.modelRequestUrls.push(String(url));
    const { text, tools } = await harness.model(request, harness.modelRequests.length - 1);
    return response(
      text ?? "",
      tools?.map((tool) => ({
        ...tool,
        id: tool.id ?? `call-${tool.name}-${(nextToolCallNumber += 1)}`,
      })),
    );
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
    const controllers = service["controllers"];
    controllers.extensionsMcp.scheduleExtensionWarmup = () => {};
    controllers.automationsTasks.startDreamCollectorMonitorIfNeeded = () => {};
    controllers.automationsTasks.startAutomationSchedulerMonitorIfNeeded = () => {};
    harness.service = service;
    harness.snapshot = await service.bootstrap({ workspaceRoot, workspaceBinding: "project" });
    return service;
  }

  async function stopHost() {
    const service = harness.service as DesktopHostService | undefined;
    harness.service = undefined as unknown as DesktopHostService;
    try {
      // Resume hooks can still be making RPCs when the timeline has settled.
      await service?.["controllers"].runtime["sessionStartQueue"].drain();
      await service?.shutdown();
    } finally {
      await closeSharedDesktopServerClient();
      await harness.daemon?.close();
      closeSessionStore(dataDir);
    }
  }

  harness.restart = async () => {
    await stopHost();
    await startDaemonProcess();
    return startService();
  };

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

  harness.turn = async (text, sessionId) => {
    await harness.service.submitUserTurn({
      text,
      ...(sessionId ? { sessionId } : {}),
    });
    return harness.settle(sessionId);
  };

  harness.close = async () => {
    try {
      await stopHost();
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
