import { rm } from "node:fs/promises";
import { onTestFinished } from "vitest";
import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";

import { SessionManager, type SessionManagerCallbacks } from "../src/session-manager.js";
import { closeSessionStore, createDaemonData } from "./daemon-data.js";

export async function sessionFixture(
  providerConfig?: Record<string, unknown> | null,
  options?: { fullCatalog?: boolean; withSpirit?: boolean },
) {
  const fixture = await createDaemonData(providerConfig, options);
  const { root, dataDir } = fixture;
  onTestFinished(async () => {
    setLlmFetchTransportOverrideForTests(undefined);
    closeSessionStore(dataDir);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return fixture;
}

export function sessionManager(dataDir: string, callbacks: Partial<SessionManagerCallbacks> = {}) {
  const manager = new SessionManager(dataDir, {
    broadcastRuntimeEvent: () => {},
    broadcastTurnFinished: () => {},
    broadcastSnapshot: () => {},
    broadcastTrustRequest: () => {},
    broadcastFileChange: () => {},
    ...callbacks,
  });
  onTestFinished(() => manager.shutdown());
  return manager;
}

export function turnManager(dataDir: string, callbacks: Partial<SessionManagerCallbacks> = {}) {
  let finish: ((reason: string, result?: unknown) => void) | undefined;
  const manager = sessionManager(dataDir, {
    ...callbacks,
    broadcastTurnFinished: (sessionId, reason, result) => {
      callbacks.broadcastTurnFinished?.(sessionId, reason, result);
      finish?.(reason, result);
    },
  });
  const turn = async (
    sessionId: string,
    params: Parameters<SessionManager["submitUserTurn"]>[1],
  ) => {
    const completed = new Promise<void>((resolve, reject) => {
      finish = (reason, result) => {
        finish = undefined;
        if (reason === "completed") resolve();
        else reject(new Error(`${reason}: ${JSON.stringify(result)}`));
      };
    });
    await Promise.all([manager.submitUserTurn(sessionId, params), completed]);
  };
  return { manager, turn };
}
