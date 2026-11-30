import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import {
  setKeyringStoreForTests,
  providerInternalKeyAccount,
} from "@spiritagent/config/credentials";
import { isSessionId, readSessionStorageKey } from "@spiritagent/sessions";

import { SessionManager } from "../src/session-manager.js";

function freshDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ss-"));
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "openai",
          apiBase: "https://api.openai.com/v1",
          transportKind: "open-responses",
          models: [{ name: "gpt-4o-mini" }, { name: "gpt-4o-mini-pane" }],
        },
      ],
      activeModel: { providerId: "openai", name: "gpt-4o-mini" },
    }),
  );
  return dir;
}

function withMockKeyring(run: () => Promise<void>): Promise<void> {
  const store = new Map<string, string>();
  setKeyringStoreForTests({
    getPassword: (service, account) => store.get(`${service}/${account}`),
    setPassword: (service, account, password) => {
      store.set(`${service}/${account}`, password);
    },
    deletePassword: (service, account) => {
      store.delete(`${service}/${account}`);
    },
  });
  // The canonical internal account scheme: provider::{id}.
  store.set(`Spirit/${providerInternalKeyAccount("openai")}`, "test-key");
  return run().finally(() => setKeyringStoreForTests(undefined));
}

/**
 * Rewrites config.json with a per-model service tier preference. `serviceTiers` is declared so
 * the file stays schema-valid for declared values (`flex`); anything else (`priority`) makes the
 * whole config fail validation, which the daemon surfaces as an unconfigured session.
 */
function writeServiceTierConfig(dir: string, serviceTier: string): void {
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "openai",
          apiBase: "https://api.openai.com/v1",
          transportKind: "open-responses",
          models: [
            { name: "gpt-4o-mini", serviceTiers: ["default", "flex"], serviceTier },
            { name: "gpt-4o-mini-pane" },
          ],
        },
      ],
      activeModel: { providerId: "openai", name: "gpt-4o-mini" },
    }),
  );
}

describe("SessionManager", () => {
  it("registers a native subagent session and resumes it by ID after restart", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const callbacks = {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      };
      const first = new SessionManager(dataDir, callbacks);
      const origin = { parentSessionId: "sess_parent", parentToolCallId: "call-1" };
      const conversationKey = join(tmpdir(), "native-chat.json");
      const created = await first.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
        title: "Original session title",
        conversationKey,
        sessionKind: "subagent",
        subagentOrigin: origin,
      });
      assert.ok(isSessionId(created.sessionId));
      assert.equal(created.sessionKind, "subagent");
      assert.deepEqual(created.subagentOrigin, origin);
      assert.ok(readSessionStorageKey(dataDir, created.sessionId));
      assert.deepEqual(first.listSessions(), []);
      await first.shutdown();

      const second = new SessionManager(dataDir, callbacks);
      const resumed = await second.resumeSession(created.sessionId, tmpdir());
      assert.equal(resumed.sessionId, created.sessionId);
      assert.equal(resumed.sessionKind, "subagent");
      assert.equal(resumed.title, "Original session title");
      assert.equal(resumed.conversationKey, conversationKey);
      assert.deepEqual(resumed.subagentOrigin, origin);
      assert.deepEqual(second.listSessions(), []);
      await second.rename(created.sessionId, "Renamed original session");
      await second.shutdown();

      const third = new SessionManager(dataDir, callbacks);
      const renamed = await third.resumeSession(created.sessionId, tmpdir());
      assert.equal(renamed.title, "Renamed original session");
      await assert.rejects(
        third.resumeSession("sess_missing", tmpdir()),
        /Stored session not found/,
      );
      await third.shutdown();
    });
  });

  it("creates, lists, and closes sessions without touching the network", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const events: string[] = [];
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: (sessionId, event) => {
          events.push(`${sessionId}:${event.kind}`);
        },
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });

      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
      });
      assert.ok(isSessionId(created.sessionId));
      assert.equal(created.isBusy, false);
      assert.equal(created.approvalLevel, "default");

      const listed = manager.listSessions();
      assert.deepEqual(
        listed.map((session) => session.sessionId),
        [created.sessionId],
      );

      // Unknown session ids fail loudly at the RPC boundary.
      await assert.rejects(
        manager.submitUserTurn("sess_missing", { text: "hi" }),
        /session not found/,
      );

      await manager.closeSession(created.sessionId);
      assert.deepEqual(manager.listSessions(), []);
      // Closing twice is a no-op.
      await manager.closeSession(created.sessionId);
    });
  });

  it("applies the requested approval level and rejects invalid busy turns", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
        approvalLevel: "bypass-approval",
        modelRef: { providerId: "openai", name: "gpt-4o-mini-pane" },
      });
      assert.equal(created.approvalLevel, "bypass-approval");
      assert.equal(created.model, "gpt-4o-mini-pane");
      const info = manager.getSession(created.sessionId);
      assert.equal(info?.hostKind, "desktop");

      await manager.setApprovalLevel(created.sessionId, "auto-approval");
      assert.equal(manager.getSession(created.sessionId)?.approvalLevel, "auto-approval");

      await manager.shutdown();
      assert.deepEqual(manager.listSessions(), []);
    });
  });

  it("projects a bridge-compatible snapshot (field parity)", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
      });

      const snapshot = manager.snapshot(created.sessionId);
      // Required fields of the legacy bridge snapshot contract.
      assert.equal(snapshot.isBusy, false);
      assert.equal(snapshot.loopEnabled, false);
      assert.equal(snapshot.approvalLevel, "default");
      assert.equal(snapshot.hasPendingApproval, false);
      assert.equal(snapshot.hasPendingManualApproval, false);
      assert.equal(snapshot.hasPendingQuestions, false);
      assert.deepEqual(snapshot.pendingImagePaths, []);
      assert.deepEqual(snapshot.pendingMcpResources, []);
      assert.deepEqual(snapshot.childSessions, []);
      // No unexpected keys beyond the bridge contract.
      const allowedKeys = new Set([
        "pendingUserTurn",
        "pendingImagePaths",
        "pendingMcpResources",
        "pendingAuxState",
        "hasPendingApproval",
        "hasPendingManualApproval",
        "hasPendingQuestions",
        "currentPendingApproval",
        "currentPendingQuestions",
        "childSessions",
        "isBusy",
        "loopEnabled",
        "approvalLevel",
        "backgroundToolStatus",
        "backgroundTasks",
        "backgroundTaskNotifications",
      ]);
      for (const key of Object.keys(snapshot)) {
        assert.ok(allowedKeys.has(key), `unexpected snapshot key: ${key}`);
      }

      await manager.shutdown();
    });
  });

  it("attach is idempotent and shares one runtime per conversationKey", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const chatPath = join(tmpdir(), "shared-chat.json");

      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
        conversationKey: chatPath,
      });
      assert.equal(created.conversationKey, chatPath);
      assert.equal(created.attachmentCount, 0);

      const duplicate = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
        conversationKey: chatPath,
      });
      assert.equal(duplicate.sessionId, created.sessionId);

      const clientA = "client-a";
      const clientB = "client-b";
      const attachA = manager.attachSession(clientA, { conversationKey: chatPath });
      assert.equal(attachA.session.sessionId, created.sessionId);
      assert.equal(attachA.session.attachmentCount, 1);

      const attachB = manager.attachSession(clientB, { sessionId: created.sessionId });
      assert.equal(attachB.session.attachmentCount, 2);

      const attachAgain = manager.attachSession(clientA, { sessionId: created.sessionId });
      assert.equal(attachAgain.session.attachmentCount, 2);

      const firstDetach = await manager.detachSession(clientA, created.sessionId);
      assert.equal(firstDetach.closed, false);
      assert.equal(manager.getSession(created.sessionId)?.sessionId, created.sessionId);

      const secondDetach = await manager.detachSession(clientB, created.sessionId);
      assert.equal(secondDetach.closed, false);
      assert.equal(manager.getSession(created.sessionId)?.attachmentCount, 0);
      assert.equal(manager.listSessions().length, 1);

      await manager.shutdown();
    });
  });

  it("migrates conversationKey when provisional path promotes to stable", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const provisional = join(tmpdir(), "provisional-chat.json");
      const stable = join(tmpdir(), "stable-chat.json");

      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
        conversationKey: provisional,
      });
      await manager.migrateConversationKey(created.sessionId, stable);

      assert.throws(
        () => manager.attachSession("client-a", { conversationKey: provisional }),
        /no live session for conversationKey/,
      );
      const attached = manager.attachSession("client-a", { conversationKey: stable });
      assert.equal(attached.session.sessionId, created.sessionId);
      assert.equal(attached.session.conversationKey, stable);

      await manager.shutdown();
    });
  });

  it("broadcasts a shared user-turn boundary before runtime execution", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const submitted: Array<{ sessionId: string; text: string; clientTurnId?: string }> = [];
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastUserTurnSubmitted: (sessionId, turn) => {
          submitted.push({
            sessionId,
            text: turn.text,
            ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
          });
        },
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
      });

      await manager.submitUserTurn(created.sessionId, {
        text: "shared boundary",
        clientTurnId: "desktop-turn-1",
      });

      assert.deepEqual(submitted, [
        {
          sessionId: created.sessionId,
          text: "shared boundary",
          clientTurnId: "desktop-turn-1",
        },
      ]);
      manager.abort(created.sessionId);
      await manager.shutdown();
    });
  });

  it("stores pushed desktop timelines, merges them into exportArchive, and clears on reset", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const broadcasts: Array<{ sessionId: string; revision: number }> = [];
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
        broadcastDesktopTimelineUpdated: (sessionId, revision) => {
          broadcasts.push({ sessionId, revision });
        },
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
      });

      // The empty baseline lets either client replay the complete journal before its first checkpoint.
      assert.deepEqual(manager.getDesktopTimeline(created.sessionId), {
        revision: 0,
        timeline: [],
      });
      const plainArchive = manager.exportArchive(created.sessionId, [], []) as Record<
        string,
        unknown
      >;
      assert.deepEqual(plainArchive["desktopMessageTimeline"], []);

      // Non-array payloads are rejected at the boundary.
      await assert.rejects(
        () =>
          manager.pushDesktopTimeline(created.sessionId, {
            timeline: { not: "an-array" },
            presentationSequence: 0,
          }),
        /desktop timeline must be an array/,
      );

      const timelineV1 = [{ turnId: 1, createdOrder: 0, segments: [] }];
      const first = await manager.pushDesktopTimeline(created.sessionId, {
        timeline: timelineV1,
        presentationSequence: 0,
      });
      assert.deepEqual(first, { ok: true, revision: 1 });
      assert.deepEqual(manager.getDesktopTimeline(created.sessionId), {
        revision: 1,
        timeline: timelineV1,
      });

      const timelineV2 = [
        { turnId: 1, createdOrder: 0, segments: [] },
        { turnId: 2, createdOrder: 1, segments: [] },
      ];
      const second = await manager.pushDesktopTimeline(created.sessionId, {
        timeline: timelineV2,
        presentationSequence: 0,
      });
      assert.deepEqual(second, { ok: true, revision: 2 });
      assert.deepEqual(broadcasts, [
        { sessionId: created.sessionId, revision: 1 },
        { sessionId: created.sessionId, revision: 2 },
      ]);

      const mergedArchive = manager.exportArchive(created.sessionId, [], []) as Record<
        string,
        unknown
      >;
      assert.deepEqual(mergedArchive["desktopMessageTimeline"], timelineV2);
      assert.equal(mergedArchive["desktopMessageTimelineRevision"], 2);

      // History replacement invalidates the stored timeline.
      await manager.replaceFromArchive(created.sessionId, {
        messages: [],
        assistantAux: [],
        llmHistory: [],
        subagentSessions: [],
        loopEnabled: false,
      });
      assert.equal(manager.getDesktopTimeline(created.sessionId), null);

      await manager.pushDesktopTimeline(created.sessionId, {
        timeline: timelineV1,
        presentationSequence: 0,
      });
      await manager.reset(created.sessionId);
      assert.deepEqual(manager.getDesktopTimeline(created.sessionId)?.timeline, []);

      await manager.shutdown();
    });
  });

  it("creates a session without an active model and rejects turns until setup", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "sn-"));
    writeFileSync(
      join(dataDir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        providers: [],
        activeModel: { providerId: "", name: "" },
      }),
    );
    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastTrustRequest: () => {},
      broadcastFileChange: () => {},
    });

    const created = await manager.createSession({
      workspaceRoot: tmpdir(),
      hostKind: "cli",
    });
    assert.ok(isSessionId(created.sessionId));
    assert.equal(created.model, "");

    await assert.rejects(
      manager.submitUserTurn(created.sessionId, { text: "hello" }),
      /No active model configured/,
    );

    await manager.closeSession(created.sessionId);
    await manager.shutdown();
  });

  it("replaceConfig re-reads config.json and surfaces invalid service tier config", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
      });

      // Same model with a new declared tier preference: the daemon re-resolves from config.json.
      writeServiceTierConfig(dataDir, "flex");
      await manager.replaceConfig(created.sessionId);
      assert.equal(manager.getSession(created.sessionId)?.model, "gpt-4o-mini");

      // A tier outside the declared list fails schema validation: the session re-resolves to
      // unconfigured and the config file is left untouched for the user to fix.
      writeServiceTierConfig(dataDir, "priority");
      const untouched = readFileSync(join(dataDir, "config.json"), "utf8");
      await manager.replaceConfig(created.sessionId);
      assert.equal(manager.getSession(created.sessionId)?.model, "");
      await assert.rejects(
        manager.submitUserTurn(created.sessionId, { text: "hi" }),
        /No active model configured/,
      );
      assert.equal(readFileSync(join(dataDir, "config.json"), "utf8"), untouched);

      await manager.shutdown();
    });
  });

  it("replaceConfig preserves real usage for conditional fast fallback and recovery", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      writeFileSync(
        join(dataDir, "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          providers: [
            {
              id: "openai",
              apiBase: "https://api.openai.com/v1",
              transportKind: "open-responses",
              sdk: "@ai-sdk/openai",
              models: [
                {
                  name: "gpt-5.4",
                  serviceTier: "fast",
                  serviceTiers: {
                    default: { body: { service_tier: "default" } },
                    flex: { body: { service_tier: "flex" } },
                    fast: { body: { service_tier: "fast" }, maxInputTokens: 278528 },
                  },
                },
              ],
            },
          ],
          activeModel: { providerId: "openai", name: "gpt-5.4" },
        }),
      );
      let turnWaiter: ((reason: string, result?: unknown) => void) | undefined;
      const waitForTurn = () =>
        new Promise<void>((resolve, reject) => {
          turnWaiter = (reason, result) => {
            turnWaiter = undefined;
            if (reason === "completed") {
              resolve();
            } else {
              reject(new Error(`${reason}: ${JSON.stringify(result)}`));
            }
          };
        });
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: (_sessionId, reason, result) => turnWaiter?.(reason, result),
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
        conversationKey: "ephemeral://tier-limit",
      });

      const requestTiers: unknown[] = [];
      let requestCount = 0;
      setLlmFetchTransportOverrideForTests(async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requestTiers.push(body.service_tier);
        assert.equal("maxInputTokens" in body, false);
        const inputTokens = requestCount++ === 0 ? 278529 : 1000;
        const message = {
          type: "message",
          id: `msg-${requestCount}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "ok", annotations: [] }],
        };
        const completed = {
          id: `resp-tier-${requestCount}`,
          object: "response",
          created_at: 0,
          model: "gpt-5.4",
          status: "completed",
          output: [message],
          usage: {
            input_tokens: inputTokens,
            output_tokens: 1,
            total_tokens: inputTokens + 1,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        };
        const events = [
          {
            type: "response.created",
            response: { ...completed, status: "in_progress", output: [] },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...message, status: "in_progress", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: message.id,
            output_index: 0,
            content_index: 0,
            delta: "ok",
          },
          {
            type: "response.output_text.done",
            item_id: message.id,
            output_index: 0,
            content_index: 0,
            text: "ok",
          },
          { type: "response.output_item.done", output_index: 0, item: message },
          { type: "response.completed", response: completed },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      });

      try {
        const firstFinished = waitForTurn();
        assert.deepEqual(await manager.submitUserTurn(created.sessionId, { text: "first" }), {
          accepted: true,
        });
        await firstFinished;
        await manager.replaceConfig(created.sessionId);
        const secondFinished = waitForTurn();
        assert.deepEqual(await manager.submitUserTurn(created.sessionId, { text: "second" }), {
          accepted: true,
        });
        await secondFinished;
        const thirdFinished = waitForTurn();
        assert.deepEqual(await manager.submitUserTurn(created.sessionId, { text: "third" }), {
          accepted: true,
        });
        await thirdFinished;
        assert.deepEqual(requestTiers, ["fast", "default", "fast"]);

        const persisted = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
        assert.equal(persisted.providers[0].models[0].serviceTier, "fast");
      } finally {
        setLlmFetchTransportOverrideForTests(undefined);
        await manager.shutdown();
      }
    });
  });

  it("createSession keeps an invalid service tier config unconfigured instead of serving it", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      writeServiceTierConfig(dataDir, "priority");
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });

      const created = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
      });
      assert.equal(created.model, "");
      await assert.rejects(
        manager.submitUserTurn(created.sessionId, { text: "hi" }),
        /No active model configured/,
      );

      await manager.shutdown();
    });
  });
});

it("serializes stable conversation creation with provisional promotion", async () => {
  await withMockKeyring(async () => {
    const dataDir = freshDataDir();
    const manager = new SessionManager(dataDir, {
      broadcastRuntimeEvent: () => {},
      broadcastTurnFinished: () => {},
      broadcastSnapshot: () => {},
      broadcastTrustRequest: () => {},
      broadcastFileChange: () => {},
    });
    const created = await manager.createSession({
      workspaceRoot: tmpdir(),
      hostKind: "desktop",
      conversationKey: "ephemeral://provisional-race",
    });
    const stable = "ephemeral://stable-race";
    const promoted = manager.migrateConversationKey(created.sessionId, stable);
    const reopened = await manager.createSession({
      workspaceRoot: tmpdir(),
      hostKind: "desktop",
      conversationKey: stable,
    });
    await promoted;
    assert.equal(reopened.sessionId, created.sessionId);
    await manager.shutdown();
  });
});
