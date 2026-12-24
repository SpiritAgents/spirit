import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  llmMessageTextContent,
  setLlmFetchTransportOverrideForTests,
} from "@spiritagent/agent-core";
import type { StoredSessionDocument } from "@spiritagent/api/stored-sessions";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";

import { executeStoredSessionCommand } from "../src/stored-session-service.js";
import { isTitleRequest, response, titleResponse } from "./model-responses.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";

async function fixture(imageGate?: Promise<void>) {
  const config = {
    schemaVersion: 1,
    providers: [
      {
        id: "studio",
        extensionId: "built-in/volcengine",
        provider: "volcengine",
        config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
        credentials: { apiKey: { value: "key" } },
      },
    ],
    activeModel: { providerId: "studio", name: "writer" },
  };
  const { dataDir, workspaceRoot } = await sessionFixture(config, { fullCatalog: true });
  const finished: string[] = [];
  const manager = sessionManager(dataDir, {
    broadcastTurnFinished: (_id, reason) => finished.push(reason),
  });
  const replies: Response[] = [];
  const calls: Array<{ kind: string; body: Record<string, unknown> }> = [];
  let domain = "LLM";
  setLlmFetchTransportOverrideForTests(async (url, init) => {
    const route = String(url);
    if (route.endsWith("/models"))
      return Response.json({
        data: [
          { id: "writer", domain: "LLM" },
          { id: "mutable", domain },
          { id: "still", domain: "ImageGeneration" },
          { id: "motion", domain: "VideoGeneration" },
        ],
      });
    if (route.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body));
      if (isTitleRequest(body)) return titleResponse("Thread");
      calls.push({ kind: "chat", body });
      return replies.shift() ?? response("Done.");
    }
    if (route.endsWith("/images/generations")) {
      calls.push({ kind: "image", body: JSON.parse(String(init?.body)) });
      if (imageGate) await imageGate;
      return Response.json({ data: [{ b64_json: "iVBORw0KGgo=" }] });
    }
    if (route.endsWith("/contents/generations/tasks")) {
      calls.push({ kind: "video", body: JSON.parse(String(init?.body)) });
      return Response.json({ id: "scene" });
    }
    if (route.endsWith("/tasks/scene"))
      return Response.json({
        status: "succeeded",
        content: { video_url: "https://fixture.invalid/clip" },
      });
    if (route.endsWith("/clip")) {
      const mp4 = Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex");
      return new Response(mp4, { headers: { "content-type": "video/mp4" } });
    }
    throw new Error(`Unexpected request: ${route}`);
  });
  const parent = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Writer",
  });
  const refresh = async (nextDomain: string) => {
    domain = nextDomain;
    const runtime = manager.providerRuntime;
    await runtime.registry.refreshCatalog(await runtime.readExtensionConfigOrEmpty(), "studio", {
      force: true,
      throwOnError: true,
    });
  };
  const waitIdle = () =>
    expect
      .poll(
        () => manager.listSessions().every((session) => !session.isBusy && !session.queuedTurns),
        { timeout: 8000, interval: 20 },
      )
      .toBe(true);
  return {
    dataDir,
    workspaceRoot,
    manager,
    calls,
    refresh,
    waitIdle,
    parent: parent.sessionId,
    config,
    replies,
    finished,
  };
}

it.each(["disabled", "moved", "media-only"])(
  "delivers a detached task once without a wakeup turn when the chat binding becomes %s",
  async (change) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { dataDir, workspaceRoot, manager, calls, refresh, waitIdle, config, replies, finished } =
      await fixture(gate);
    const { sessionId } = await manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      title: "Artwork",
      approvalLevel: "bypass-approval",
      modelRef: { providerId: "studio", name: "mutable" },
    });
    replies.push(
      response("", {
        name: "execute",
        arguments: {
          code: 'return await tools.image.generate({model:"studio::still",prompt:"Landscape"})',
          background: { delay: 0 },
        },
      }),
    );
    try {
      await manager.submitUserTurn(sessionId, { text: "Render this in the background." });
      await waitIdle();
      await expect
        .poll(() => calls.some(({ kind }) => kind === "image"), { timeout: 8000, interval: 20 })
        .toBe(true);
      expect(manager.snapshot(sessionId).backgroundTasks).toMatchObject([
        { background: true, status: "running" },
      ]);
      if (change === "media-only") {
        await refresh("ImageGeneration");
      } else {
        const provider = config.providers[0]!;
        if (change === "moved") provider.config.baseUrl = "https://replacement.invalid/v1";
        await writeFile(
          path.join(dataDir, "config.json"),
          JSON.stringify({
            ...config,
            providers: [{ ...provider, enabled: change !== "disabled" }],
          }),
        );
      }
    } finally {
      release();
    }
    await expect
      .poll(() => manager.snapshot(sessionId).backgroundTaskNotifications, {
        timeout: 8000,
        interval: 20,
      })
      .toHaveLength(1);
    await waitIdle();
    const store = openSessionStore(dataDir);
    const archive = store.readArchive(sessionId);
    expect(archive.backgroundTaskNotifications).toMatchObject([
      { restored: false, task: { status: "completed" } },
    ]);
    const { task, content } = archive.backgroundTaskNotifications![0]!;
    expect(store.getBackgroundTask(sessionId, task.id)?.notificationDelivered).toBe(true);
    expect(
      archive.llmHistory.filter((message) => llmMessageTextContent(message.content) === content),
    ).toHaveLength(1);
    await manager.closeSession(sessionId);
    await manager.resumeSession(sessionId, workspaceRoot);
    expect(manager.snapshot(sessionId).backgroundTaskNotifications).toHaveLength(1);
    expect(finished).toEqual(["completed"]);
    expect(calls.map(({ kind }) => kind).sort()).toEqual(["chat", "chat", "image"]);
  },
);

it("routes the next turn by the refreshed catalog for the same exact model ID in both directions", async () => {
  const { manager, calls, parent, refresh, waitIdle } = await fixture();
  const { sessionId } = await manager.createThread(parent, "child", {
    kind: "user",
    title: "Artwork",
    message: "Plan",
    model: "studio::mutable",
  });
  await waitIdle();
  expect(calls.map((request) => request.kind)).toEqual(["chat"]);
  await refresh("ImageGeneration");
  await manager.sendMessage(parent, sessionId, "Render");
  await waitIdle();
  expect(calls[1]).toMatchObject({ kind: "image", body: { model: "mutable", prompt: "Render" } });
  await refresh("LLM");
  await manager.submitUserTurn(sessionId, { text: "Explain" });
  await waitIdle();
  expect(calls.map((request) => request.kind)).toEqual(["chat", "image", "chat"]);
  expect(JSON.stringify(calls[2]?.body.messages)).toContain("Explain");
});

it("does not forward a pinned thread when its operation disappears or its endpoint changes", async () => {
  const { manager, calls, parent, refresh, waitIdle, config, dataDir } = await fixture();
  await refresh("ImageGeneration");
  const { sessionId } = await manager.createThread(parent, "child", {
    kind: "user",
    title: "Design",
    message: "Draft",
    model: "studio::mutable",
    generation_options: { size: "1536x1024" },
  });
  await waitIdle();
  await refresh("LLM");
  await expect(manager.submitUserTurn(sessionId, { text: "Unsafe" })).rejects.toThrow(
    /generation_options/u,
  );
  const workspaceRoot = manager.getSession(sessionId)!.workspaceRoot;
  await manager.closeSession(sessionId);
  await manager.resumeSession(sessionId, workspaceRoot);
  await expect(manager.submitUserTurn(sessionId, { text: "Reopened" })).rejects.toThrow(
    /generation_options/u,
  );
  await refresh("ImageGeneration");
  await manager.rebindUnconfiguredSessions("studio");
  await manager.submitUserTurn(sessionId, { text: "Revise" });
  await waitIdle();
  expect(calls[1]).toMatchObject({ kind: "image", body: { prompt: "Revise", size: "1536x1024" } });
  config.providers[0]!.config.baseUrl = "https://replacement.invalid/v1";
  await writeFile(path.join(dataDir, "config.json"), JSON.stringify(config));
  await manager.refreshExtensions();
  await expect(manager.submitUserTurn(sessionId, { text: "Private" })).rejects.toThrow(
    /provider changed/u,
  );
  expect(calls).toHaveLength(2);
});

it("blocks a disabled generation extension and resumes the same thread after it returns", async () => {
  const { manager, calls, parent, waitIdle } = await fixture();
  const { sessionId } = await manager.createThread(parent, "child", {
    kind: "user",
    title: "Design",
    message: "Draft",
    model: "studio::still",
    generation_options: { size: "1536x1024" },
  });
  await waitIdle();
  const setEnabled = async (enabled: boolean) => {
    await manager.extensionRuntime.manager.setEnabled("built-in/image-generate", enabled);
    await manager.refreshExtensions();
  };
  await setEnabled(false);
  await expect(manager.submitUserTurn(sessionId, { text: "Unavailable" })).rejects.toThrow(
    /capability/u,
  );
  expect(calls).toHaveLength(1);
  const workspaceRoot = manager.getSession(sessionId)!.workspaceRoot;
  await manager.closeSession(sessionId);
  await manager.resumeSession(sessionId, workspaceRoot);
  await expect(manager.submitUserTurn(sessionId, { text: "Still unavailable" })).rejects.toThrow(
    /capability/u,
  );
  await setEnabled(true);
  await manager.submitUserTurn(sessionId, { text: "Next" });
  await waitIdle();
  expect(calls[1]).toMatchObject({ kind: "image", body: { prompt: "Next", size: "1536x1024" } });
});

it("projects the image and video cards on first open after multiple delegated turns with saved history", async () => {
  const { manager, parent, dataDir, waitIdle } = await fixture();
  const { sessionId } = await manager.createThread(parent, "visible", {
    kind: "user",
    title: "Storyboard",
    message: "Landscape",
    model: "studio::still",
  });
  await waitIdle();
  await manager.sendMessage(parent, sessionId, "Animate", { model: "studio::motion" });
  await waitIdle();
  await manager.closeSession(sessionId);
  const store = openSessionStore(dataDir);
  expect(
    store.readArchive(sessionId).llmHistory.filter(({ role }) => role === "tool"),
  ).toHaveLength(2);
  const document = (await executeStoredSessionCommand(
    "session.loadStored",
    { sessionId },
    { spiritDataDir: dataDir, sessions: manager },
  )) as StoredSessionDocument;
  expect(document.desktopMessageTimeline).toHaveLength(0);
  const messages = document.projectedMessages!;
  expect(messages.filter(({ role }) => role === "user").map(({ content }) => content)).toEqual([
    "Landscape",
    "Animate",
  ]);
  expect(messages.flatMap((message) => (message.tool ? [message.tool] : []))).toMatchObject([
    {
      phase: "succeeded",
      artifact: "image",
      imagePaths: [expect.any(String)],
      toolCardHeadlines: expect.any(Object),
    },
    {
      phase: "succeeded",
      artifact: "video",
      videoPaths: [expect.any(String)],
      toolCardHeadlines: expect.any(Object),
    },
  ]);
});
