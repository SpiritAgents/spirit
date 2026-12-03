import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import {
  setKeyringStoreForTests,
  providerInternalSlotAccount,
} from "@spiritagent/config/credentials";
import { isSessionId } from "@spiritagent/sessions";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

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
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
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
  // The canonical internal account scheme: provider::{id}::{slot}.
  store.set(`Spirit/${providerInternalSlotAccount("openai", "apiKey")}`, "test-key");
  return run().finally(() => setKeyringStoreForTests(undefined));
}

/**
 * Rewrites config.json with a per-model service tier preference. A blank tier fails schema
 * validation, which the daemon surfaces as an unconfigured session.
 */
function writeServiceTierConfig(dir: string, serviceTier: string): void {
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "openai",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
          models: [
            {
              name: "gpt-4o-mini",
              profile: { serviceTiers: [{ id: "default" }, { id: "flex" }] },
              serviceTier,
            },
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
      const created = await first.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "desktop",
        title: "Original session title",
        sessionKind: "subagent",
        origin: { subagentOrigin: origin },
      });
      assert.ok(isSessionId(created.sessionId));
      assert.equal(created.sessionKind, "subagent");
      assert.deepEqual(created.subagentOrigin, origin);
      assert.equal(openSessionStore(dataDir).getSession(created.sessionId)?.kind, "subagent");
      assert.deepEqual(first.listSessions(), []);
      await first.shutdown();

      const second = new SessionManager(dataDir, callbacks);
      const resumed = await second.resumeSession(created.sessionId, tmpdir());
      assert.equal(resumed.sessionId, created.sessionId);
      assert.equal(resumed.sessionKind, "subagent");
      assert.equal(resumed.title, "Original session title");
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

  it("opening a session by ID is idempotent and attaches share its one runtime", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const sessionId = randomUUID();

      const [created, concurrent] = await Promise.all([
        manager.createSession({ workspaceRoot: tmpdir(), hostKind: "desktop", sessionId }),
        manager.createSession({ workspaceRoot: tmpdir(), hostKind: "desktop", sessionId }),
      ]);
      assert.equal(created.sessionId, sessionId);
      assert.equal(concurrent.sessionId, sessionId);
      assert.equal(created.sessionKind, "default");
      assert.equal(created.attachmentCount, 0);

      const duplicate = await manager.createSession({
        workspaceRoot: tmpdir(),
        hostKind: "cli",
        sessionId,
      });
      assert.equal(duplicate.sessionId, created.sessionId);
      assert.equal(manager.listSessions().length, 1);

      const clientA = "client-a";
      const clientB = "client-b";
      const attachA = manager.attachSession(clientA, { sessionId });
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

  it("collects only old user-facing drafts that are not live", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const store = openSessionStore(dataDir);
      const now = Date.now();
      const old = now - 2 * 24 * 60 * 60 * 1000;
      const session = (overrides: { createdAtUnixMs: number; kind?: "default" | "subagent" }) => {
        const id = randomUUID();
        store.createSession({ id, workspaceRoot: dataDir, ...overrides });
        return id;
      };
      const abandoned = session({ createdAtUnixMs: old });
      const recent = session({ createdAtUnixMs: now });
      const subagent = session({ createdAtUnixMs: old, kind: "subagent" });
      const used = session({ createdAtUnixMs: old });
      store.updateSession(used, { initialized: true });
      const live = await manager.createSession({ workspaceRoot: dataDir, hostKind: "desktop" });
      // An old draft that is live in this daemon is still in use.
      const liveOld = await manager.createSession({
        workspaceRoot: dataDir,
        hostKind: "desktop",
        sessionId: session({ createdAtUnixMs: old }),
      });

      assert.equal(await manager.collectAbandonedDrafts(now), 1);
      assert.ok(store.getSession(liveOld.sessionId));

      assert.equal(store.getSession(abandoned), undefined);
      assert.ok(store.getSession(recent));
      assert.ok(store.getSession(subagent));
      assert.ok(store.getSession(used));
      assert.ok(store.getSession(live.sessionId));
      await manager.shutdown();
    });
  });

  it("moves a draft to another workspace and discards only sessions without history", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      const store = openSessionStore(dataDir);
      const sessionId = randomUUID();
      const firstWorkspace = mkdtempSync(join(tmpdir(), "sw-"));
      const secondWorkspace = mkdtempSync(join(tmpdir(), "sw-"));

      await manager.createSession({
        workspaceRoot: firstWorkspace,
        hostKind: "desktop",
        sessionId,
      });
      const moved = await manager.createSession({
        workspaceRoot: secondWorkspace,
        hostKind: "desktop",
        sessionId,
      });
      assert.equal(moved.workspaceRoot, secondWorkspace);
      assert.equal(store.getSession(sessionId)?.workspaceRoot, secondWorkspace);

      // A stored draft is moved the same way after its runtime is gone.
      await manager.closeSession(sessionId);
      const reopened = await manager.createSession({
        workspaceRoot: firstWorkspace,
        hostKind: "desktop",
        sessionId,
      });
      assert.equal(reopened.workspaceRoot, firstWorkspace);
      assert.equal(reopened.restoredFromDisk, false);

      assert.deepEqual(await manager.discardDraft(sessionId), { discarded: true });
      assert.equal(manager.getSession(sessionId), undefined);
      assert.equal(store.getSession(sessionId), undefined);
      assert.deepEqual(await manager.discardDraft(sessionId), { discarded: false });

      // A session that shows a conversation is kept, live or not.
      const kept = await manager.createSession({
        workspaceRoot: firstWorkspace,
        hostKind: "desktop",
      });
      await manager.pushDesktopTimeline(kept.sessionId, {
        presentationSequence: 0,
        turnCount: 1,
        turns: [{ position: 0, turn: { turnId: 1 } }],
      });
      assert.deepEqual(await manager.discardDraft(kept.sessionId), { discarded: false });
      assert.equal(manager.getSession(kept.sessionId)?.sessionId, kept.sessionId);
      await manager.closeSession(kept.sessionId);
      assert.deepEqual(await manager.discardDraft(kept.sessionId), { discarded: false });
      assert.equal(store.getSession(kept.sessionId)?.initialized, true);
      await assert.rejects(
        manager.createSession({
          workspaceRoot: secondWorkspace,
          hostKind: "desktop",
          sessionId: kept.sessionId,
        }),
        /belongs to a different workspace/,
      );

      await manager.shutdown();
      rmSync(firstWorkspace, { recursive: true, force: true });
      rmSync(secondWorkspace, { recursive: true, force: true });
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

      // A push names the turns that changed; anything else is rejected at the boundary.
      await assert.rejects(
        () =>
          manager.pushDesktopTimeline(created.sessionId, {
            turnCount: 1,
            turns: { not: "an-array" },
            presentationSequence: 0,
          }),
        /a timeline update needs a turn count and the changed turns/,
      );

      const timelineV1 = [{ turnId: 1, createdOrder: 0, segments: [] }];
      const first = await manager.pushDesktopTimeline(created.sessionId, {
        turnCount: 1,
        turns: [{ position: 0, turn: timelineV1[0] }],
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
      // Only the new turn is sent; the stored first turn stays.
      const second = await manager.pushDesktopTimeline(created.sessionId, {
        turnCount: 2,
        turns: [{ position: 1, turn: timelineV2[1] }],
        presentationSequence: 0,
        subagentTimelines: {
          "subagent-a": { turnCount: 1, turns: [{ position: 0, turn: { turnId: 9 } }] },
          "subagent-b": { turnCount: 1, turns: [{ position: 0, turn: { turnId: 8 } }] },
        },
      });
      assert.deepEqual(second, { ok: true, revision: 2 });
      const store = openSessionStore(dataDir);
      assert.deepEqual(store.readSubagentTimelines(created.sessionId), {
        "subagent-a": [{ turnId: 9 }],
        "subagent-b": [{ turnId: 8 }],
      });
      await manager.pushDesktopTimeline(created.sessionId, {
        turnCount: 2,
        turns: [],
        presentationSequence: 0,
        retainSubagentTimelines: ["subagent-b"],
      });
      assert.deepEqual(store.readSubagentTimelines(created.sessionId), {
        "subagent-b": [{ turnId: 8 }],
      });
      assert.deepEqual(broadcasts, [
        { sessionId: created.sessionId, revision: 1 },
        { sessionId: created.sessionId, revision: 2 },
        { sessionId: created.sessionId, revision: 3 },
      ]);

      const mergedArchive = manager.exportArchive(created.sessionId, [], []) as Record<
        string,
        unknown
      >;
      assert.deepEqual(mergedArchive["desktopMessageTimeline"], timelineV2);
      assert.equal(mergedArchive["desktopMessageTimelineRevision"], 3);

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
        turnCount: 1,
        turns: [{ position: 0, turn: timelineV1[0] }],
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

      // An invalid serviceTier value fails schema validation: the session re-resolves to
      // unconfigured and the config file is left untouched for the user to fix.
      writeServiceTierConfig(dataDir, "");
      const untouched = readFileSync(join(dataDir, "config.json"), "utf8");
      await manager.replaceConfig(created.sessionId);
      assert.equal(manager.getSession(created.sessionId)?.model, "");
      await assert.rejects(
        manager.submitUserTurn(created.sessionId, { text: "hi" }),
        /Invalid configuration/,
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
              extensionId: "built-in/custom",
              provider: "custom",
              config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
              credentials: { apiKey: { value: "test-key" } },
              models: [
                {
                  name: "gpt-5.4",
                  serviceTier: "priority",
                  profile: {
                    serviceTiers: [
                      { id: "default" },
                      { id: "flex" },
                      { id: "priority", maxInputTokens: 278528 },
                    ],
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
        title: "Tier limit",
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
        assert.deepEqual(requestTiers, ["priority", "default", "priority"]);

        const persisted = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
        assert.equal(persisted.providers[0].models[0].serviceTier, "priority");
      } finally {
        setLlmFetchTransportOverrideForTests(undefined);
        await manager.shutdown();
      }
    });
  });

  it("createSession keeps an invalid service tier config unconfigured instead of serving it", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      writeServiceTierConfig(dataDir, "");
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
        /Invalid configuration/,
      );

      await manager.shutdown();
    });
  });

  it("exposes providerId on SessionInfo across createSession and replaceConfig (#10.10)", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      writeFileSync(
        join(dataDir, "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          providers: [
            {
              id: "provider-a",
              extensionId: "built-in/custom",
              provider: "custom",
              config: { protocol: "chat-completions", baseUrl: "https://a.invalid/v1" },
              credentials: { apiKey: { value: "key-a" } },
              models: [{ name: "shared-model" }],
            },
            {
              id: "provider-b",
              extensionId: "built-in/custom",
              provider: "custom",
              config: { protocol: "chat-completions", baseUrl: "https://b.invalid/v1" },
              credentials: { apiKey: { value: "key-b" } },
              models: [{ name: "shared-model" }],
            },
          ],
          activeModel: { providerId: "provider-a", name: "shared-model" },
        }),
      );
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
      });
      try {
        const created = await manager.createSession({
          workspaceRoot: tmpdir(),
          hostKind: "desktop",
        });
        assert.equal(created.providerId, "provider-a");
        assert.equal(created.model, "shared-model");

        await manager.replaceConfig(created.sessionId, {
          providerId: "provider-b",
          name: "shared-model",
        });
        const updated = manager.getSession(created.sessionId);
        assert.equal(updated?.providerId, "provider-b");
        assert.equal(updated?.model, "shared-model");
      } finally {
        await manager.shutdown();
      }
    });
  });

  it("drops unsupported media parts or falls back to media-capable activeModel during session title generation (#10.8)", async () => {
    await withMockKeyring(async () => {
      const dataDir = freshDataDir();
      writeFileSync(
        join(dataDir, "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          providers: [
            {
              id: "provider-a",
              extensionId: "built-in/custom",
              provider: "custom",
              config: { protocol: "chat-completions", baseUrl: "https://a.invalid/v1" },
              credentials: { apiKey: { value: "key-a" } },
              models: [
                {
                  name: "text-only-secondary",
                  profile: { capabilities: ["languageModel"] },
                },
                {
                  name: "vision-active",
                  profile: { capabilities: ["languageModel", "image"] },
                },
              ],
            },
          ],
          activeModel: { providerId: "provider-a", name: "vision-active" },
          secondaryLanguageModel: { providerId: "provider-a", name: "text-only-secondary" },
        }),
      );

      let titleResolve!: (title: string) => void;
      const titleReady = new Promise<string>((resolve) => {
        titleResolve = resolve;
      });
      const manager = new SessionManager(dataDir, {
        broadcastRuntimeEvent: () => {},
        broadcastTurnFinished: () => {},
        broadcastSnapshot: () => {},
        broadcastTrustRequest: () => {},
        broadcastFileChange: () => {},
        broadcastTitleUpdated: (_sid, title) => {
          titleResolve(title);
        },
      });
      try {
        const capturedCalls: Array<{ modelName: string; partTypes: string[] }> = [];
        const providerRuntime = (
          manager as unknown as {
            providerRuntime: {
              registry: {
                generateJsonSchema: (
                  config: unknown,
                  req: {
                    modelName: string;
                    messages: Array<{ role: string; content: Array<{ type: string }> }>;
                  },
                ) => Promise<{ value: { title: string } }>;
              };
            };
          }
        ).providerRuntime;
        providerRuntime.registry.generateJsonSchema = async (_config, req) => {
          const userMsg = req.messages[0];
          capturedCalls.push({
            modelName: req.modelName,
            partTypes: Array.isArray(userMsg?.content)
              ? userMsg.content.map((part) => part.type)
              : [],
          });
          return { value: { title: "Image Turn Title" } };
        };

        const created = await manager.createSession({
          workspaceRoot: tmpdir(),
          hostKind: "desktop",
        });
        const session = (
          manager as unknown as {
            sessions: Map<
              string,
              {
                runtimeResult: {
                  runtime: {
                    history: () => Array<Record<string, unknown>>;
                  };
                };
              }
            >;
            maybeGenerateTitleAfterFirstTurn: (session: unknown, userText: string) => void;
          }
        ).sessions.get(created.sessionId);
        assert.ok(session);
        session.runtimeResult.runtime.history = () => [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe this image" },
              { type: "image", path: "/tmp/sample.png" },
            ],
          },
          { role: "assistant", content: [{ type: "text", text: "It is a sample." }] },
        ];
        (
          manager as unknown as {
            scheduleSessionTitleGenerationIfNeeded: (session: unknown, userText: string) => void;
          }
        ).scheduleSessionTitleGenerationIfNeeded(session, "Describe this image");

        const generated = await titleReady;
        assert.equal(generated, "Image Turn Title");
        assert.equal(capturedCalls.length, 1);
        assert.equal(capturedCalls[0]?.modelName, "vision-active");
        assert.deepEqual(capturedCalls[0]?.partTypes, ["text", "image"]);
      } finally {
        await manager.shutdown();
      }
    });
  });
});
