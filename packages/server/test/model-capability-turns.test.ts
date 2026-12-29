import path from "node:path";
import { link, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import {
  setLlmFetchTransportOverrideForTests,
  type JsonValue,
  type RuntimeEvent,
} from "@spiritagent/agent-core";
import { openSessionStore } from "@spiritagent/sessions/store/session-store";
import { generatedImageMarkdownRef, generatedVideoMarkdownRef } from "@spiritagent/workspace";
import { listSessionModels } from "../src/session-model-catalog.js";
import { sessionFixture, sessionManager } from "./session-fixture.js";
import { isTitleRequest, response, titleResponse } from "./model-responses.js";

const png = Buffer.from("iVBORw0KGgo=", "base64");
const mp4 = Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex");

// Drive a real catalog, two provider adapters, and both installed operation extensions.
async function studio(enableEditing = false) {
  const { dataDir, workspaceRoot } = await sessionFixture(
    {
      schemaVersion: 1,
      providers: [
        {
          id: "studio",
          extensionId: "built-in/volcengine",
          provider: "volcengine",
          config: { protocol: "chat-completions", baseUrl: "https://fixture.invalid/v1" },
          credentials: { apiKey: { value: "key" } },
        },
        ...(enableEditing
          ? [
              {
                id: "editor",
                extensionId: "built-in/openai",
                provider: "openai",
                config: { baseUrl: "https://editor.invalid/v1" },
                credentials: { apiKey: { value: "other-key" } },
              },
            ]
          : []),
      ],
      activeModel: { providerId: "studio", name: "writer" },
    },
    { fullCatalog: true },
  );
  const calls: Record<string, unknown>[] = [];
  const events: { sessionId: string; event: RuntimeEvent<JsonValue> }[] = [];
  const replies: Response[] = [];
  const chats: string[] = [];
  let blocked: AbortSignal | null | undefined;
  setLlmFetchTransportOverrideForTests(async (url, init) => {
    const route = String(url);
    if (route === "https://editor.invalid/v1/models") {
      return Response.json({ data: [{ id: "gpt-image-test" }, { id: "dall-e-test" }] });
    }
    if (route === "https://editor.invalid/v1/images/edits") {
      if (!(init?.body instanceof FormData)) throw new Error("Missing form");
      const file = init.body.get("image");
      if (!(file instanceof Blob)) throw new Error("Missing reference");
      calls.push({
        prompt: init.body.get("prompt"),
        model: init.body.get("model"),
        bytes: [...(await file.bytes())],
      });
      return Response.json({ data: [{ b64_json: "iVBORw0KGgo=" }] });
    }
    if (route.endsWith("/models"))
      return Response.json({
        data: [
          { id: "writer", domain: "VLM", modalities: { input_modalities: ["image", "video"] } },
          { id: "canvas", domain: "ImageGeneration" },
          { id: "motion", domain: "VideoGeneration" },
        ],
      });
    if (route.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body));
      if (isTitleRequest(body)) return titleResponse("Design");
      chats.push(JSON.stringify(body.messages));
      return replies.shift() ?? response("Done.");
    }
    if (route.endsWith("/images/generations")) {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (body.prompt === "Hold") {
        blocked = init?.signal;
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("Cancelled")), {
            once: true,
          }),
        );
      }
      if (body.prompt === "Corrupt") return Response.json({ data: [{ b64_json: "AQID" }] });
      return Response.json({
        data: [{ b64_json: "iVBORw0KGgo=", revised_prompt: "Revised prompt" }],
      });
    }
    if (route.endsWith("/contents/generations/tasks")) {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "scene" });
    }
    if (route.endsWith("/tasks/scene"))
      return Response.json({
        status: "succeeded",
        content: { video_url: "https://fixture.invalid/clip" },
      });
    if (route.endsWith("/clip"))
      return new Response(mp4, { headers: { "content-type": "video/mp4" } });
    throw new Error(`Unexpected endpoint ${route}`);
  });
  const manager = sessionManager(dataDir, {
    broadcastRuntimeEvent(sessionId, event) {
      events.push({ sessionId, event });
    },
  });
  const open = async (name: string) => {
    const { sessionId } = await manager.createSession({
      workspaceRoot,
      hostKind: "desktop",
      title: "Studio",
      modelRef: { providerId: "studio", name },
    });
    manager.attachSession("client", { sessionId });
    return sessionId;
  };
  const invoke = async (sessionId: string, code: string) => {
    replies.push(
      response("", {
        id: `exec-${chats.length}`,
        name: "execute",
        arguments: { code, background: { type: false } },
      }),
    );
    await manager.submitUserTurn(sessionId, { text: "Run" });
    await waitIdle();
  };
  const waitIdle = () =>
    expect
      .poll(
        () =>
          manager
            .listSessions({ includeSubagents: true })
            .every((s) => !s.isBusy && !s.queuedTurns),
        { timeout: 8000, interval: 20 },
      )
      .toBe(true);
  return {
    manager,
    workspaceRoot,
    dataDir,
    calls,
    events,
    open,
    invoke,
    waitIdle,
    chats,
    blocked: () => blocked,
  };
}

it("executes installed generation tools with catalog IDs and attaches managed assets to the inner cards", async () => {
  const { open, invoke, calls, events, chats, dataDir } = await studio();
  const id = await open("writer");
  await invoke(
    id,
    `const {models} = await tools.spirit.models({capability:"imageGeneration"});
    if (models[0].operations[0].tool !== "tools.image.generate") throw new Error("Wrong tool");
    return await tools.image.generate({model:models[0].id,prompt:"Landscape",size:"1536x1024"});`,
  );
  expect(calls).toEqual([{ model: "canvas", prompt: "Landscape", size: "1536x1024" }]);
  const cards = () =>
    events.flatMap(({ event }) =>
      event.kind === "tool-execution-finished" && event.execution.artifacts?.length
        ? [event.execution]
        : [],
    );
  expect(cards()).toMatchObject([
    {
      toolName: "tool_call",
      request: { mcpToolCard: { artifact: "image", headlines: expect.any(Object) } },
      artifacts: [{ kind: "image", path: expect.stringContaining("generated-images") }],
    },
  ]);
  const image = generatedImageMarkdownRef(cards()[0]!.artifacts![0]!.path);
  expect(chats.at(-1)).toContain(`![Generated image](${image})`);
  await invoke(
    id,
    `const result = await tools.video.generate({model:"studio::motion",prompt:"Waves",duration:6,aspect_ratio:"16:9"});
    return result.videos[0].embed_markdown;`,
  );
  expect(calls.at(-1)).toMatchObject({ model: "motion", duration: 6, ratio: "16:9" });
  expect(cards()[1]).toMatchObject({
    request: { mcpToolCard: { artifact: "video", headlines: expect.any(Object) } },
    artifacts: [{ kind: "video", path: expect.stringContaining("generated-videos") }],
  });
  const video = generatedVideoMarkdownRef(cards()[1]!.artifacts![0]!.path);
  expect(chats.at(-1)).toContain(video);
  expect(chats.at(-1)).toContain("controls></video>");
  expect(chats.at(-1)).not.toMatch(/data:(image|video)\//u);
  const history = openSessionStore(dataDir).readArchive(id).llmHistory;
  expect(
    history.flatMap(({ content }) =>
      content.filter(({ type }) => type === "image" || type === "video"),
    ),
  ).toEqual([]);

  await invoke(id, `return await tools.read_file({path:"${image}"});`);
  expect(chats.at(-1)).toContain("data:image/png;base64,iVBORw0KGgo=");
});

it("only advertises a session tool path for the active owner of a model operation", async () => {
  const { open, manager } = await studio();
  const id = await open("writer");
  const runtime = manager["requireSession"](id).runtimeResult;
  await runtime.mcpService.ensureToolingCache();
  const tool = async () =>
    (await listSessionModels(manager.providerRuntime, runtime)).find(
      (item) => item.id === "studio::canvas",
    )?.operations?.[0]?.tool;
  const getDescriptors = runtime.toolExecutor.codeModeToolDescriptors.bind(runtime.toolExecutor);
  const owner = runtime.mcpService.lookupExtensionServerOwnership("image");
  expect(owner).toBeDefined();
  const descriptors = vi
    .spyOn(runtime.toolExecutor, "codeModeToolDescriptors")
    .mockImplementation(() =>
      getDescriptors().map((entry) =>
        entry.canonicalName === "mcp:image/generate"
          ? { ...entry, jsPath: "image_2.generate" }
          : entry,
      ),
    );
  const lookup = vi.spyOn(runtime.mcpService, "lookupExtensionServerOwnership");
  try {
    expect((await tool())?.jsPath).toBe("image_2.generate");
    lookup.mockReturnValue({ ...owner!, extensionId: "local/overlay" });
    expect(await tool()).toEqual({ server: "image", name: "generate" });
  } finally {
    lookup.mockRestore();
    descriptors.mockRestore();
  }
});

it("carries authorized references through the tool, managed refs and the composer", async () => {
  const { open, manager, workspaceRoot, invoke, calls, waitIdle, chats } = await studio(true);
  const id = await open("writer");
  const file = path.join(workspaceRoot, "source.png");
  await writeFile(file, png);
  await invoke(
    id,
    `const first = await tools.image.generate({model:"editor::gpt-image-test",prompt:"Draft",reference_images:["source.png"]});
    return await tools.image.generate({model:"editor::gpt-image-test",prompt:"Update",reference_images:[first.images[0].image_ref]});`,
  );
  const expected = (prompt: string) => ({ prompt, model: "gpt-image-test", bytes: [...png] });
  expect(calls).toEqual([expected("Draft"), expected("Update")]);
  expect(chats.at(-1)).toContain("generated/image/");
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Editor",
    modelRef: { providerId: "editor", name: "gpt-image-test" },
  });
  manager.attachSession("client", { sessionId });
  for (const [text, source] of [
    ["Revise", file],
    ["Edit", "./source.png"],
  ] as const) {
    await manager.submitUserTurn(sessionId, { text, explicitImages: [source] });
    await waitIdle();
    expect(calls.at(-1)).toEqual(expected(text));
  }

  await manager.submitUserTurn(sessionId, {
    text: "Retouch",
    explicitWorkspaceFiles: [{ kind: "image", path: "source.png", attachedAtUnixMs: Date.now() }],
  });
  await waitIdle();
  expect(calls.at(-1)).toEqual(expected("Retouch"));
  const image = await manager.providerRuntime.assets.save(png, "image/png");
  await manager.submitUserTurn(sessionId, {
    text: "Reuse",
    explicitImages: [generatedImageMarkdownRef(image.id)],
  });
  await waitIdle();
  expect(calls.at(-1)).toEqual(expected("Reuse"));
});

it("rejects mismatched operations, options and inputs before provider dispatch", async () => {
  const { open, invoke, calls, chats } = await studio(true);
  const id = await open("writer");
  for (const args of [
    { model: "studio::motion" },
    { model: "studio::canvas", aspect_ratio: "16:9" },
    { model: "editor::dall-e-test", reference_images: ["source.png"] },
    { model: "canvas" },
  ]) {
    await invoke(
      id,
      `return await tools.image.generate(${JSON.stringify({ ...args, prompt: "Draft" })});`,
    );
    expect(chats.at(-1)).toMatch(
      /does not support|invalid|unknown|unavailable|reference_images|not found/iu,
    );
  }
  expect(calls).toHaveLength(0);
});

it("checks the original managed reference against the approved path and file at dispatch", async () => {
  const { open, manager, invoke, workspaceRoot, calls, chats } = await studio(true);
  const id = await open("writer");
  const { assets } = manager.providerRuntime;
  const image = await assets.save(png, "image/png");
  const ref = generatedImageMarkdownRef(image.id);
  const source = path.join(workspaceRoot, "source.png");
  await writeFile(source, png);
  await expect(assets.readReferenceImage(ref, source)).rejects.toThrow(/authorized/u);
  await expect(
    assets.readReferenceImage(generatedVideoMarkdownRef(image.id), image.id),
  ).rejects.toThrow(/generated image/u);
  await link(image.id, path.join(workspaceRoot, "copy.png"));
  await invoke(
    id,
    `return await tools.image.generate({model:"editor::gpt-image-test",prompt:"Edit",reference_images:["${ref}"]});`,
  );
  expect(chats.at(-1)).toContain("supported image files");
  expect(calls).toHaveLength(0);

  await unlink(image.id);
  await symlink(source, image.id);
  await expect(assets.readReferenceImage(ref, image.id)).rejects.toThrow(/supported image/u);
  await unlink(source);
  await symlink(path.join(workspaceRoot, "copy.png"), source);
  await expect(assets.readReferenceImage("source.png", source)).rejects.toThrow(/supported image/u);
});

it("rejects a direct reference replaced with a different valid image after capture", async () => {
  const { manager, workspaceRoot, dataDir, waitIdle, calls } = await studio(true);
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Editor",
    modelRef: { providerId: "editor", name: "gpt-image-test" },
  });
  const source = path.join(workspaceRoot, "source.png");
  await writeFile(source, png);
  const store = openSessionStore(dataDir);
  const save = store.saveHistoryMedia.bind(store);
  vi.spyOn(store, "saveHistoryMedia").mockImplementationOnce(async (...args) => {
    const snapshot = await save(...args);
    await writeFile(snapshot, Buffer.concat([png, Buffer.from("changed")]));
    return snapshot;
  });
  await manager.submitUserTurn(sessionId, { text: "Edit", explicitImages: [source] });
  await waitIdle();
  expect(calls).toHaveLength(0);
  expect(store.readArchive(sessionId).llmHistory.at(-1)).toMatchObject({
    role: "tool",
    content: [{ type: "text", text: expect.stringContaining("Invalid history media") }],
  });
});

it("rejects direct references that escape the workspace or have multiple hard links", async () => {
  const { manager, workspaceRoot, dataDir, waitIdle, calls, events } = await studio(true);
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    title: "Editor",
    modelRef: { providerId: "editor", name: "gpt-image-test" },
  });
  const outside = path.join(dataDir, "outside.png");
  await writeFile(outside, png);
  await symlink(outside, path.join(workspaceRoot, "escape.png"));
  const source = path.join(workspaceRoot, "source.png");
  await writeFile(source, png);
  await link(source, path.join(workspaceRoot, "linked.png"));
  for (const reference of [path.relative(workspaceRoot, outside), "escape.png", "linked.png"]) {
    await manager.submitUserTurn(sessionId, {
      text: "Edit",
      explicitWorkspaceFiles: [{ kind: "image", path: reference, attachedAtUnixMs: Date.now() }],
    });
    await waitIdle();
  }
  expect(calls).toHaveLength(0);
  expect(
    events.flatMap(({ event }) =>
      event.kind === "tool-execution-finished" ? [event.execution.failed] : [],
    ),
  ).toEqual([true, true, true]);
});

it("rejects a connection changed between direct model binding and dispatch", async () => {
  const { manager, open, calls, dataDir, waitIdle } = await studio();
  const id = await open("canvas");
  const runtime = manager.providerRuntime;
  const config = structuredClone(await runtime.readExtensionConfigOrEmpty());
  config.providers[0]!.config = {
    protocol: "chat-completions",
    baseUrl: "https://moved.invalid/v1",
  };
  vi.spyOn(runtime, "readExtensionConfigOrEmpty").mockResolvedValue(config);
  await manager.submitUserTurn(id, { text: "Draw" });
  await waitIdle();
  expect(calls).toHaveLength(0);
  const history = openSessionStore(dataDir).readArchive(id).llmHistory;
  expect(history.at(-1)).toMatchObject({
    role: "tool",
    content: [{ type: "text", text: expect.stringContaining("provider changed") }],
  });
});

it("fails the turn without exposing a generated file with an invalid signature", async () => {
  const { open, manager, waitIdle, calls, events } = await studio();
  const id = await open("canvas");
  await manager.submitUserTurn(id, { text: "Corrupt" });
  await waitIdle();
  expect(calls).toHaveLength(1);
  const completed = events.flatMap(({ event }) =>
    event.kind === "tool-execution-finished" ? [event.execution] : [],
  );
  expect(completed).toMatchObject([{ failed: true }]);
  expect(completed[0]!.artifacts).toBeUndefined();
});

it("shares direct generation between the composer, created threads and follow-ups without a chat request", async () => {
  const { open, manager, invoke, calls, events, dataDir, waitIdle, chats } = await studio();
  const id = await open("writer");
  await invoke(
    id,
    `return await tools.spirit.create_thread({kind:"user",title:"Scene",model:"studio::canvas",message:"Cover",generation_options:{size:"1536x1024"}});`,
  );
  expect(calls).toEqual([{ model: "canvas", prompt: "Cover", size: "1536x1024" }]);
  const child = manager.listSessions().find((s) => s.sessionId !== id)!;
  await invoke(
    id,
    `return await tools.spirit.send_message({thread_id:"${child.sessionId}",message:"Pan",model:"studio::motion",generation_options:{duration:7}});`,
  );
  expect(calls.at(-1)).toMatchObject({
    model: "motion",
    content: [{ type: "text", text: "Pan" }],
    duration: 7,
  });
  const before = chats.length;
  await manager.submitUserTurn(child.sessionId, { text: "Zoom" });
  await waitIdle();
  expect(calls.at(-1)).toMatchObject({
    model: "motion",
    content: [{ type: "text", text: "Zoom" }],
    duration: 7,
  });
  expect(chats).toHaveLength(before);
  const generations = events
    .filter(({ sessionId }) => sessionId === child.sessionId)
    .flatMap(({ event }) => (event.kind === "tool-execution-finished" ? [event.execution] : []));
  for (const { request } of generations) expect(request).toMatchObject({ directModelTurn: true });
  const outputs = generations.flatMap(({ artifacts }) => artifacts ?? []);
  expect(outputs.map((a) => a.kind)).toEqual(["image", "video", "video"]);
  expect(await readFile(outputs[1]!.path)).toEqual(mp4);
  const history = openSessionStore(dataDir).readArchive(child.sessionId).llmHistory;
  const summaries = [
    `![Generated image](${generatedImageMarkdownRef(outputs[0]!.path)})`,
    ...outputs
      .slice(1)
      .map(({ path }) => `<video src="${generatedVideoMarkdownRef(path)}" controls></video>`),
  ];
  expect(
    history.filter((message) => message.role === "tool").map(({ content }) => content),
  ).toEqual(summaries.map((text) => [{ type: "text", text }]));
  await Promise.all(outputs.map(({ path }) => unlink(path)));
  await manager.replaceConfig(child.sessionId, { providerId: "studio", name: "writer" });
  await manager.submitUserTurn(child.sessionId, { text: "Explain the scene" });
  await waitIdle();
  expect(chats).toHaveLength(before + 1);
  expect(chats.at(-1)).toContain("Explain the scene");
  expect(chats.at(-1)).toContain(generatedVideoMarkdownRef(outputs[1]!.path));
});

it("cancels direct requests without leaving a dangling tool call or blocking the next turn", async () => {
  const { open, manager, calls, events, waitIdle, blocked, dataDir } = await studio();
  const id = await open("canvas");
  await manager.submitUserTurn(id, { text: "Hold" });
  await expect.poll(() => blocked() !== undefined).toBe(true);
  await manager.abort(id);
  expect(blocked()?.aborted).toBe(true);
  await manager.submitUserTurn(id, { text: "Finish" });
  await waitIdle();
  expect(calls).toHaveLength(2);
  expect(
    events.flatMap(({ event }) =>
      event.kind === "tool-execution-finished" ? [event.execution.failed] : [],
    ),
  ).toEqual([true, false]);
  const history = openSessionStore(dataDir).readArchive(id).llmHistory;
  expect(history.filter((message) => message.role === "tool")).toHaveLength(2);
});

it("keeps auxiliary requests on the submitted chat prefix across media switches", async () => {
  const { manager, workspaceRoot, dataDir, waitIdle, chats } = await studio();
  const store = openSessionStore(dataDir);
  const stream = vi.spyOn(manager.providerRuntime.registry, "streamChatTurn");
  const requests = () => stream.mock.calls.map(([, request]) => request);
  const purposes = () => requests().map(({ purpose }) => purpose);
  const writer = { providerId: "studio", name: "writer" };
  const canvas = { providerId: "studio", name: "canvas" };
  const { sessionId } = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    modelRef: writer,
    origin: { promptCacheKey: "fork-origin" },
  });
  const nameWorktree = () =>
    manager.generateWorktreeNames(sessionId, {
      task: "Draft a scene",
      baseBranch: "main",
      repoRoot: workspaceRoot,
    });
  await manager.submitUserTurn(sessionId, { text: "Draft a scene" });
  await waitIdle();
  await expect.poll(purposes).toEqual(["agent", "session-title"]);
  expect(requests()[1]!.messages.slice(0, -1)).toEqual(requests()[0]!.messages);
  expect(store.requireSession(sessionId).requestSource?.model).toEqual(writer);

  // Catch-up requested after switching must not replay the writer's conversation to the image model.
  await manager.replaceConfig(sessionId, canvas);
  manager.setComposerPredictionInterest(sessionId, "client", true);
  await expect(nameWorktree()).resolves.toMatchObject({
    branchName: expect.stringMatching(/^spirit\//u),
  });
  await manager.submitUserTurn(sessionId, { text: "Render a scene" });
  await waitIdle();
  expect(store.requireSession(sessionId).requestSource).toBeUndefined();
  expect(store.readComposerPredictionSource(sessionId)).toBeUndefined();
  await manager.replaceConfig(sessionId, writer);
  await nameWorktree();
  expect(purposes()).toEqual(["agent", "session-title"]);

  await manager.submitUserTurn(sessionId, { text: "Explain the composition" });
  await waitIdle();
  await expect.poll(purposes).toEqual(["agent", "session-title", "agent", "composer-prediction"]);
  const calls = requests();
  for (const request of calls) {
    expect(request).toMatchObject({
      promptCacheKey: "fork-origin",
      instanceId: "studio",
      modelName: "writer",
    });
  }
  // Asset handles are request-scoped. Compare the actual serialized prefix after rebinding.
  await expect.poll(() => chats.length).toBe(3);
  expect(JSON.parse(chats[2]!).slice(0, -2)).toEqual(JSON.parse(chats[1]!));
  expect(store.requireSession(sessionId).requestSource?.model).toEqual(writer);

  const fresh = await manager.createSession({
    workspaceRoot,
    hostKind: "desktop",
    modelRef: canvas,
  });
  manager.setComposerPredictionInterest(fresh.sessionId, "client", true);
  await manager.submitUserTurn(fresh.sessionId, { text: "A lighthouse" });
  await waitIdle();
  expect(store.requireSession(fresh.sessionId)).toMatchObject({
    title: "A lighthouse",
    titleSource: "seed",
  });
  expect(requests()).toHaveLength(calls.length);
});
