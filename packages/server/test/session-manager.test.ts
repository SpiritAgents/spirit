import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";
import { isSessionId } from "@spiritagent/sessions";
import { closeSessionStore, openSessionStore } from "@spiritagent/sessions/store/session-store";
import { isTitleRequest, titleResponse, response } from "./model-responses.js";
import { sessionFixture, sessionManager, turnManager } from "./session-fixture.js";

beforeEach(() => {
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
  return () => setKeyringStoreForTests(undefined);
});

function writeServiceTierConfig(dir: string, serviceTier: string): void {
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
          manualModels: [
            {
              name: "fixture-model",
              profile: { serviceTiers: [{ id: "default" }, { id: "flex" }] },
            },
            { name: "next-model" },
          ],
          modelPreferences: {
            "fixture-model": {
              serviceTier,
            },
          },
        },
      ],
      activeModel: { providerId: "fixture", name: "fixture-model" },
    }),
  );
}

describe("SessionManager", () => {
  it("broadcasts the busy snapshot when manual compaction starts", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    setLlmFetchTransportOverrideForTests(async () => response("Summary"));
    const broadcastSnapshot = vi.fn();
    const manager = sessionManager(dataDir, { broadcastSnapshot });
    const { sessionId } = await manager.createSession({ workspaceRoot, hostKind: "desktop" });

    await manager.compactHistory(sessionId);
    expect(broadcastSnapshot).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        isBusy: true,
        pendingAuxState: expect.objectContaining({ kind: "compacting" }),
      }),
    );
  });

  it.each(["startExtensions", "refreshExtensions"] as const)(
    "aborts and drains %s before disposing the extension host",
    async (operation) => {
      const { dataDir } = await sessionFixture();
      const manager = sessionManager(dataDir);
      await manager.ensureExtensionsReady();
      const extensions = manager.extensionRuntime.manager;
      const [installed] = await extensions.list();
      assert.ok(installed);
      const startup = (id: string) => ({
        ...installed,
        id,
        enabled: true,
        manifest: {
          ...installed.manifest,
          main: "index.mjs",
          activationEvents: ["onStartup" as const],
        },
      });
      vi.spyOn(extensions, "list").mockResolvedValue([startup("first"), startup("second")]);
      const events: string[] = [];
      vi.spyOn(extensions, "run").mockImplementation(async ({ id, signal }) => {
        events.push(id);
        assert.ok(signal);
        if (!signal.aborted) {
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        events.push("settled");
      });
      vi.spyOn(extensions, "deactivateAll").mockImplementation(async () => {
        events.push("disposed");
      });

      const pending = manager[operation]();
      await expect.poll(() => events.length).toBe(1);
      await manager.shutdown();
      await pending;
      await manager.refreshExtensions();
      expect(events).toEqual(["first", "settled", "disposed"]);
    },
  );

  it("registers a native subagent session and resumes it by ID after restart", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    const first = sessionManager(dataDir);
    const origin = { parentSessionId: "sess_parent", parentToolCallId: "call-1" };
    const created = await first.createSession({
      workspaceRoot,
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
    closeSessionStore(dataDir);

    const second = sessionManager(dataDir);
    const resumed = await second.resumeSession(created.sessionId, workspaceRoot);
    assert.equal(resumed.sessionId, created.sessionId);
    assert.equal(resumed.sessionKind, "subagent");
    assert.equal(resumed.title, "Original session title");
    assert.deepEqual(resumed.subagentOrigin, origin);
    assert.deepEqual(second.listSessions(), []);
    await second.rename(created.sessionId, "Renamed original session");
    await second.shutdown();
    closeSessionStore(dataDir);

    const third = sessionManager(dataDir);
    const renamed = await third.resumeSession(created.sessionId, workspaceRoot);
    assert.equal(renamed.title, "Renamed original session");
    await assert.rejects(
      third.resumeSession("sess_missing", workspaceRoot),
      /Stored session not found/,
    );
  });

  it("opening a session by ID is idempotent and attaches share its one runtime", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    const manager = sessionManager(dataDir);
    const sessionId = randomUUID();

    const [created, concurrent] = await Promise.all([
      manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId }),
      manager.createSession({ workspaceRoot, hostKind: "desktop", sessionId }),
    ]);
    assert.equal(created.sessionId, sessionId);
    assert.equal(concurrent.sessionId, sessionId);
    assert.equal(created.sessionKind, "default");
    assert.equal(created.attachmentCount, 0);

    const duplicate = await manager.createSession({
      workspaceRoot,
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
  });

  it("collects only old user-facing drafts that are not live", async () => {
    const { dataDir } = await sessionFixture();
    const manager = sessionManager(dataDir);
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
  });

  it("moves a draft to another workspace and discards only sessions without history", async () => {
    const { root, dataDir, workspaceRoot } = await sessionFixture();
    const manager = sessionManager(dataDir);
    const store = openSessionStore(dataDir);
    const sessionId = randomUUID();
    const firstWorkspace = workspaceRoot;
    const secondWorkspace = join(root, "other");
    mkdirSync(secondWorkspace);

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
  });

  it("stores pushed desktop timelines, merges them into exportArchive, and clears on reset", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    const broadcasts: Array<{ sessionId: string; revision: number }> = [];
    const manager = sessionManager(dataDir, {
      broadcastDesktopTimelineUpdated: (sessionId, revision) => {
        broadcasts.push({ sessionId, revision });
      },
    });
    const created = await manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
    });

    // The empty baseline lets either client replay the complete journal before its first checkpoint.
    assert.deepEqual(manager.getDesktopTimeline(created.sessionId), {
      revision: 0,
      timeline: [],
      projectedMessages: [],
    });
    const plainArchive = manager.exportArchive(created.sessionId, [], []) as Record<
      string,
      unknown
    >;
    assert.deepEqual(plainArchive["desktopMessageTimeline"], []);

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
      projectedMessages: [],
    });

    const timelineV2 = [
      { turnId: 1, createdOrder: 0, segments: [] },
      { turnId: 2, createdOrder: 1, segments: [] },
    ];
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

    await manager.replaceFromArchive(created.sessionId, {
      messages: [],
      assistantAux: [],
      llmHistory: [],
      subagentSessions: [],
    });
    assert.equal(manager.getDesktopTimeline(created.sessionId), null);
    assert.deepEqual(broadcasts.at(-1), { sessionId: created.sessionId, revision: 4 });
    const reset = manager.readPresentation(created.sessionId, 3);
    assert.equal(reset.desktopMessageTimelineRevision, 4);
    assert.ok("desktopMessageTimeline" in reset);
    assert.deepEqual(reset.desktopMessageTimeline, []);
    const conversation = manager.readConversation(created.sessionId, 3);
    assert.equal(conversation.revision, 4);
    assert.deepEqual(conversation.projectedMessages, []);
  });

  it("creates a session without an active model and rejects turns until setup", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture({
      schemaVersion: 1,
      providers: [],
      activeModel: { providerId: "", name: "" },
    });
    const manager = sessionManager(dataDir);

    const created = await manager.createSession({
      workspaceRoot,
      hostKind: "cli",
    });
    assert.ok(isSessionId(created.sessionId));
    assert.equal(created.model, "");

    await assert.rejects(
      manager.submitUserTurn(created.sessionId, { text: "hello" }),
      /No active model configured/,
    );

    await manager.closeSession(created.sessionId);
  });

  it("replaceConfig re-reads config.json and surfaces invalid service tier config", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture();
    const manager = sessionManager(dataDir);
    const created = await manager.createSession({
      workspaceRoot,
      hostKind: "cli",
    });

    writeServiceTierConfig(dataDir, "flex");
    await manager.replaceConfig(created.sessionId);
    assert.equal(manager.getSession(created.sessionId)?.model, "fixture-model");

    writeServiceTierConfig(dataDir, "");
    const untouched = readFileSync(join(dataDir, "config.json"), "utf8");
    await manager.replaceConfig(created.sessionId);
    assert.equal(manager.getSession(created.sessionId)?.model, "");
    await assert.rejects(
      manager.submitUserTurn(created.sessionId, { text: "hi" }),
      /Invalid configuration/,
    );
    assert.equal(readFileSync(join(dataDir, "config.json"), "utf8"), untouched);
  });

  it("falls back from priority above its token limit and recovers after a smaller turn", async () => {
    // The transport SDK gates priority processing by model ID.
    const { dataDir, workspaceRoot } = await sessionFixture({
      schemaVersion: 1,
      providers: [
        {
          id: "fixture",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "responses", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "test-key" } },
          manualModels: [
            {
              name: "gpt-5.4",
              profile: {
                serviceTiers: [
                  { id: "default" },
                  { id: "flex" },
                  { id: "priority", maxInputTokens: 278528 },
                ],
              },
            },
          ],
          modelPreferences: {
            "gpt-5.4": {
              serviceTier: "priority",
            },
          },
        },
      ],
      activeModel: { providerId: "fixture", name: "gpt-5.4" },
    });
    const { manager, turn } = turnManager(dataDir);
    const created = await manager.createSession({
      workspaceRoot,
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

    await turn(created.sessionId, { text: "first" });
    await manager.replaceConfig(created.sessionId);
    await turn(created.sessionId, { text: "second" });
    await turn(created.sessionId, { text: "third" });
    assert.deepEqual(requestTiers, ["priority", "default", "priority"]);
    const persisted = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    assert.equal(persisted.providers[0].modelPreferences["gpt-5.4"].serviceTier, "priority");
  });

  it("forks the submitted vision request for its title and preserves generated and manual titles across switches", async () => {
    const selected = { providerId: "provider-a", name: "vision-selected" };
    const activeModel = { providerId: "provider-b", name: "text-default" };
    const { dataDir, workspaceRoot } = await sessionFixture({
      schemaVersion: 1,
      providers: [
        {
          id: "provider-a",
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://a.invalid/v1" },
          credentials: { apiKey: { value: "key-a" } },
          manualModels: [
            {
              name: selected.name,
              profile: {
                capabilities: ["languageModel", "image"],
                effort: { values: ["low", "high"] },
                thinking: { switchable: true, defaultState: "off" },
                serviceTiers: [{ id: "priority" }],
                modes: ["focused"],
              },
            },
          ],
          modelPreferences: {
            [selected.name]: {
              effort: "low",
              thinkingEnabled: true,
              serviceTier: "priority",
              mode: "focused",
            },
          },
        },
        {
          id: activeModel.providerId,
          extensionId: "built-in/custom",
          provider: "custom",
          config: { protocol: "chat-completions", baseUrl: "https://b.invalid/v1" },
          credentials: { apiKey: { value: "key-b" } },
          manualModels: [{ name: activeModel.name, profile: { capabilities: ["languageModel"] } }],
        },
      ],
      activeModel,
    });
    const image = join(workspaceRoot, "sample.png");
    writeFileSync(
      image,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );

    const titleRequests: Array<{ model: string; messages: { content: unknown }[] }> = [];
    let firstMessages: unknown;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    setLlmFetchTransportOverrideForTests(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      if (!isTitleRequest(request)) {
        firstMessages ??= request.messages;
        await waiting;
        return response("Answer");
      }
      titleRequests.push(request);
      return titleResponse("Generated title");
    });
    const { manager, turn } = turnManager(dataDir);
    const stream = vi.spyOn(manager.providerRuntime.registry, "streamChatTurn");
    const { sessionId } = await manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      modelRef: selected,
      effort: "high",
    });
    const store = openSessionStore(dataDir);
    const pending = turn(sessionId, { text: "Describe this image", explicitImages: [image] });
    try {
      await expect.poll(() => firstMessages, { timeout: 8_000 }).toBeDefined();
      expect(stream).toHaveBeenCalledOnce();
    } finally {
      release();
    }
    await pending;
    await expect.poll(() => store.getSession(sessionId)?.titleSource).toBe("llm");
    const [, primary] = stream.mock.calls[0]!;
    const [, fork] = stream.mock.calls[1]!;
    expect(primary.promptCacheKey).toBeTruthy();
    expect(fork).toMatchObject({
      purpose: "session-title",
      instanceId: selected.providerId,
      modelName: selected.name,
      resolvedModel: {
        knobs: { effort: "high", thinking: true, serviceTier: "priority", mode: "focused" },
      },
      promptCacheKey: primary.promptCacheKey,
      system: primary.system,
      tools: primary.tools,
    });
    expect(titleRequests[0]!.messages.slice(0, -1)).toEqual(firstMessages);
    expect(titleRequests).toMatchObject([
      {
        model: selected.name,
        messages: expect.arrayContaining([
          expect.objectContaining({
            content: expect.arrayContaining([expect.objectContaining({ type: "image_url" })]),
          }),
        ]),
      },
    ]);

    await manager.replaceConfig(sessionId, activeModel);
    await turn(sessionId, { text: "Follow up" });
    assert.equal(manager.getSession(sessionId)?.title, "Generated title");
    assert.equal(store.getSession(sessionId)?.title, "Generated title");
    assert.equal(store.getSession(sessionId)?.titleSource, "llm");

    await manager.rename(sessionId, "Manual title");
    await manager.replaceConfig(sessionId, selected);
    await turn(sessionId, { text: "Another message" });
    assert.equal(manager.getSession(sessionId)?.title, "Manual title");
    assert.equal(store.getSession(sessionId)?.title, "Manual title");
    assert.equal(store.getSession(sessionId)?.titleSource, "manual");
    assert.equal(titleRequests.length, 1);
  });

  it("exposes spirit.set_thread_title across all hosts and broadcasts manual titleSource", async () => {
    const { dataDir, workspaceRoot } = await sessionFixture(undefined, { withSpirit: true });
    const titleUpdates: Array<{
      sessionId: string;
      title: string;
      titleSource?: string | undefined;
    }> = [];
    const { manager, turn } = turnManager(dataDir, {
      broadcastTitleUpdated: (sessionId, title, titleSource) => {
        titleUpdates.push({ sessionId, title, titleSource });
      },
    });
    const store = openSessionStore(dataDir);

    for (const hostKind of ["cli", "desktop", "web", "acp"] as const) {
      let called = false;
      setLlmFetchTransportOverrideForTests(async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        if (isTitleRequest(request)) return titleResponse("Ignored generated title");
        if (called) return response("ok");
        called = true;
        return response("", {
          name: "execute",
          arguments: {
            code: `
              if (typeof tools.desktop?.set_thread_title === "function") {
                throw new Error("set_thread_title should not be exposed under tools.desktop");
              }
              return await tools.spirit.set_thread_title({ title: "Renamed from ${hostKind}" });
            `,
          },
        });
      });

      const { sessionId } = await manager.createSession({ workspaceRoot, hostKind });
      await turn(sessionId, { text: `Rename ${hostKind} thread` });
      assert.equal(manager.getSession(sessionId)?.title, `Renamed from ${hostKind}`);
      assert.equal(store.getSession(sessionId)?.title, `Renamed from ${hostKind}`);
      assert.equal(store.getSession(sessionId)?.titleSource, "manual");
      assert.ok(
        titleUpdates.some(
          (entry) =>
            entry.sessionId === sessionId &&
            entry.title === `Renamed from ${hostKind}` &&
            entry.titleSource === "manual",
        ),
      );
    }
  });
});
