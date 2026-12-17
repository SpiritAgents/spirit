import { randomUUID } from "node:crypto";
import { onTestFinished } from "vitest";
import {
  setLlmFetchTransportOverrideForTests,
  type JsonValue,
  type RuntimeEvent,
} from "@spiritagent/agent-core";

import { createServerRuntime } from "../src/runtime-factory.js";
import { response } from "./model-responses.js";

type RequestBody = {
  tools?: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content?: unknown }>;
};

export function executeResponse(id: string, code: string, delay?: number) {
  const args = { code, ...(delay === undefined ? {} : { background: { type: true, delay } }) };
  return response("", { id, name: "execute", arguments: args });
}

export async function scriptedRuntime(
  { workspaceRoot, dataDir }: { workspaceRoot: string; dataDir: string },
  replies: (Response | string)[],
) {
  const requests: RequestBody[] = [];
  const events: RuntimeEvent<JsonValue>[] = [];
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)));
    const reply = replies.shift();
    if (!reply) throw new Error(`Unexpected LLM request #${requests.length}`);
    return typeof reply === "string" ? response(reply) : reply;
  });
  const serverRuntime = await createServerRuntime({
    workspaceRoot,
    spiritDataDir: dataDir,
    sessionId: randomUUID(),
    hostKind: "cli",
    approvalLevel: "bypass-approval",
    onEvent: (event) => events.push(event),
  });
  onTestFinished(() => serverRuntime.dispose());
  return { runtime: serverRuntime.runtime, requests, events };
}
