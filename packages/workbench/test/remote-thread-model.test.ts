import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";

import { loadConfig, saveDefaultModel } from "@spiritagent/sessions/host/storage";
import { createSessionId } from "@spiritagent/sessions";
import {
  openSessionStore,
  type StoredSessionModel,
} from "@spiritagent/sessions/store/session-store";
import { startDaemonHost, type DaemonHostHarness } from "./daemon-host-harness.js";

const foreground = { providerId: "fixture", name: "fixture-model" };
const remote = { providerId: "fixture", name: "next-model" };

function holdReply(host: DaemonHostHarness) {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const reply = new Promise<void>((resolve) => {
    release = resolve;
  });
  host.model = async () => {
    entered();
    await reply;
    return { text: "Original response" };
  };
  return { started, release };
}

async function openRemoteThread(modelRef: StoredSessionModel = remote) {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  if (modelRef.options?.effort) {
    await host.service.providerModelsUpdatePreferences({
      instanceId: modelRef.providerId,
      modelName: modelRef.name,
      patch: { profile: { capabilities: ["languageModel"], effort: { values: ["low", "high"] } } },
    });
  }
  const sessionId = createSessionId();
  const store = openSessionStore(host.dataDir);
  store.createSession({
    id: sessionId,
    workspaceRoot: host.workspaceRoot,
    modelRef: { ...modelRef, selectedByThread: true },
  });
  const page = host.page();
  const viewed = await page.open(sessionId);
  assert.deepEqual(viewed.config.activeModel, {
    providerId: modelRef.providerId,
    name: modelRef.name,
  });
  assert.equal(host.bundle(sessionId).runtime, undefined);
  return { host, page, sessionId, store, viewed };
}

test("a model chosen before the first remote turn overrides the stored thread selection", async () => {
  const { host, sessionId, store } = await openRemoteThread();
  await host.service.switchPaneModel({ sessionId, modelRef: foreground });
  await host.turn("Use the selected model", sessionId);
  assert.equal(host.modelRequests[0]?.model, foreground.name);
  assert.equal(store.getSession(sessionId)?.modelRef?.name, foreground.name);
});

test.each(["remote", "foreground"])(
  "a rejected %s model switch keeps the previous binding and default until a retry succeeds",
  async (target) => {
    const { host, page, sessionId: remoteId, store } = await openRemoteThread(foreground);
    const sessionId = target === "remote" ? remoteId : host.snapshot.activeSession!.sessionId;
    const call = host.client.call.bind(host.client);
    let reject = true;
    host.client.call = async (method, params) => {
      if (method === "session.replaceConfig" && reject) {
        reject = false;
        throw new Error("Model change rejected");
      }
      return call(method, params);
    };
    const request = { sessionId, modelRef: remote };
    const select = () =>
      target === "remote"
        ? page.invoke("switchPaneModel", { request })
        : host.service.switchPaneModel(request);
    await assert.rejects(select, /Model change rejected/);
    assert.deepEqual((await page.poll()).config.activeModel, foreground);
    assert.deepEqual((await loadConfig()).activeModel, foreground);
    await host.turn("Use the original model", sessionId);
    assert.equal(host.modelRequests[0]?.model, foreground.name);
    assert.equal(store.getSession(sessionId)?.modelRef?.name, foreground.name);

    assert.deepEqual((await select()).config.activeModel, remote);
    assert.deepEqual((await loadConfig()).activeModel, remote);
    await host.turn("Use the new model", sessionId);
    assert.equal(host.modelRequests[1]?.model, remote.name);
    assert.equal(store.getSession(sessionId)?.modelRef?.name, remote.name);
  },
);

test("a busy first attachment refuses a picker change without saving or deferring it", async () => {
  const { host, page, sessionId, store } = await openRemoteThread(foreground);
  const { started, release } = holdReply(host);
  const select = () => page.invoke("switchPaneModel", { request: { sessionId, modelRef: remote } });
  await host.client.call("session.create", { sessionId, workspaceRoot: host.workspaceRoot });
  try {
    await host.client.call("session.submitUserTurn", { sessionId, text: "Finish this request" });
    await started;
    assert.equal(host.modelRequests.length, 1);
    await assert.rejects(select);
    assert.deepEqual((await loadConfig()).activeModel, foreground);
    assert.deepEqual((await page.poll()).config.activeModel, foreground);
  } finally {
    release();
  }
  await vi.waitFor(async () => {
    const { snapshot } = await host.client.call<{ snapshot: { isBusy: boolean } }>("session.poll", {
      sessionId,
    });
    assert.equal(snapshot.isBusy, false);
  });
  assert.equal(store.getSession(sessionId)?.modelRef?.name, foreground.name);
  const selected = await select();
  assert.equal(selected.conversation.messages.at(-1)?.content, "Original response");
  assert.deepEqual(selected.config.activeModel, remote);
  assert.deepEqual((await loadConfig()).activeModel, remote);
});

test("replacing manual models refreshes the settings snapshot without changing the active model", async () => {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  const before = host.snapshot.config.providers.find(
    (provider) => provider.id === foreground.providerId,
  )!;
  const models = [
    {
      name: foreground.name,
      protocol: "messages",
      profile: {
        displayName: "Local",
        capabilities: ["languageModel"],
        contextLength: 8192,
        thinking: { switchable: true as const, defaultState: "on" as const },
      },
    },
    { name: "new-model", protocol: "responses" },
  ];
  await host.service.providerManualModelsReplace({
    instanceId: before.id,
    models,
    expectedModels: before.manualModels!,
  });
  const snapshot = await host.service.poll();
  assert.deepEqual(
    snapshot.config.providers.find((provider) => provider.id === before.id)?.manualModels,
    models,
  );
  assert.deepEqual(snapshot.config.activeModel, foreground);
  assert.equal(host.modelRequests.length, 0);
});

test("provider edits keep the foreground binding separate from a remote default", async () => {
  const { host, sessionId } = await openRemoteThread(foreground);
  await host.service.switchPaneModel({ sessionId, modelRef: remote });
  await saveDefaultModel(remote);
  await host.service.providerManualModelsAdd({
    instanceId: foreground.providerId,
    models: [{ name: "another-model" }],
    setActiveModel: false,
  });
  assert.deepEqual((await loadConfig()).activeModel, remote);
  assert.deepEqual((await host.service.poll()).config.activeModel, foreground);
  await host.turn("Use the original model");
  assert.equal(host.modelRequests[0]?.model, foreground.name);
  await host.service.providerManualModelsRemove({
    instanceId: foreground.providerId,
    modelName: foreground.name,
  });
  const unavailable = await host.service.poll();
  assert.equal(unavailable.config.activeApiKeyConfigured, false);
  assert.deepEqual((await loadConfig()).activeModel, remote);
  await assert.rejects(() => host.service.submitUserTurn({ text: "Keep the original route" }));
  assert.equal(host.modelRequests.length, 1);
  assert.equal((await host.service.poll()).conversation.isBusy, false);
  await host.service.providerManualModelsAdd({
    instanceId: remote.providerId,
    models: [{ name: "chosen-model" }],
    setActiveModel: { providerId: remote.providerId, name: "chosen-model" },
  });
  assert.equal((await host.service.poll()).config.activeModel.name, "chosen-model");
  await host.turn("Use the explicitly selected model");
  assert.equal(host.modelRequests[1]?.model, "chosen-model");
});

test("a passive remote first turn keeps the foreground model and its send gate", async () => {
  const { host, page, sessionId } = await openRemoteThread();
  await host.turn("Use the saved selection", sessionId);
  assert.equal(host.modelRequests[0]?.model, remote.name);
  const local = await host.service.poll();
  assert.equal(local.activeSession?.sessionId, host.snapshot.activeSession?.sessionId);
  assert.deepEqual(local.config.activeModel, foreground);
  assert.equal(local.config.activeApiKeyConfigured, true);
  assert.deepEqual((await page.poll()).config.activeModel, remote);
});

test.each([
  { providerId: "fixture", name: "unavailable" },
  { providerId: "unavailable", name: foreground.name },
])(
  "the unavailable remote target $providerId/$name cannot borrow the foreground send gate",
  async (model) => {
    const { host, page, sessionId, viewed } = await openRemoteThread(model);
    assert.equal(viewed.config.activeApiKeyConfigured, false);
    assert.equal((await host.service.poll()).config.activeApiKeyConfigured, true);
    const selected = await page.invoke("switchPaneModel", {
      request: { sessionId, modelRef: remote },
    });
    assert.equal(selected.activeSession?.sessionId, sessionId);
    assert.deepEqual(selected.config.activeModel, remote);
    assert.equal(selected.config.activeApiKeyConfigured, true);
    assert.equal((await page.poll()).config.activeApiKeyConfigured, true);
  },
);

test("a ready remote model can send without a foreground selection", async () => {
  const { host, page, sessionId } = await openRemoteThread();
  const cleared = await host.service.updateConfig({ activeModel: { providerId: "", name: "" } });
  assert.equal(cleared.config.activeApiKeyConfigured, false);
  const viewed = await page.poll();
  assert.equal(viewed.config.activeApiKeyConfigured, true);
  await host.turn("Send to the remote model", sessionId);
  assert.equal(host.modelRequests[0]?.model, remote.name);
  const foregroundSnapshot = await host.service.poll();
  assert.deepEqual(foregroundSnapshot.config.activeModel, cleared.config.activeModel);
  assert.equal(foregroundSnapshot.config.activeApiKeyConfigured, false);
});

test("a rejected first submission leaves the foreground model and readiness intact", async () => {
  const { host, page, sessionId } = await openRemoteThread();
  const call = host.client.call.bind(host.client);
  host.client.call = async (method, params) => {
    if (method === "session.submitUserTurn") throw new Error("Submission rejected");
    return call(method, params);
  };
  await assert.rejects(
    () => host.service.submitUserTurn({ sessionId, text: "Start this thread" }),
    /Submission rejected/,
  );
  assert.equal((await page.poll()).conversation.isBusy, false);
  const local = await host.service.poll();
  assert.equal(local.activeSession?.sessionId, host.snapshot.activeSession?.sessionId);
  assert.deepEqual(local.config.activeModel, foreground);
  assert.equal(local.config.activeApiKeyConfigured, true);
  assert.equal(local.conversation.messages.length, 0);
});

test("editing preferences before a remote turn resets only that model's thread overrides", async () => {
  const { host, sessionId, store } = await openRemoteThread({
    ...remote,
    options: { effort: "high" },
  });
  const since = host.rpcCalls.length;
  await host.service.providerModelsUpdatePreferences({
    instanceId: remote.providerId,
    modelName: remote.name,
    patch: { effort: "low" },
  });
  assert.deepEqual(
    host.rpc("session.replaceConfig", since).map(({ params }) => params.sessionId),
    [sessionId],
  );
  assert.equal(store.getSession(sessionId)?.modelRef?.options, undefined);
  assert.deepEqual((await host.service.poll()).config.activeModel, foreground);
  await host.turn("Use the updated preferences", sessionId);
  assert.equal(host.modelRequests[0]?.model, remote.name);
});

test.each(["before attach", "after attach", "before attach and a provider edit"])(
  "a remote turn started %s completes before preferences are rebound once",
  async (timing) => {
    const { host, page, sessionId, store } = await openRemoteThread({
      ...remote,
      options: { effort: "high" },
    });
    const { started, release } = holdReply(host);
    const call = host.client.call.bind(host.client);
    const start = async () => {
      await call("session.submitUserTurn", { sessionId, text: "Finish this request" });
      await started;
    };
    try {
      if (timing !== "after attach") {
        await call("session.create", { sessionId, workspaceRoot: host.workspaceRoot });
        await start();
      } else {
        let submitted = false;
        host.client.call = async (method, params) => {
          if (method === "session.replaceConfig" && !submitted) {
            submitted = true;
            await start();
          }
          return call(method, params);
        };
      }
      await host.service.providerModelsUpdatePreferences({
        instanceId: remote.providerId,
        modelName: remote.name,
        patch: { effort: "low" },
      });
      if (timing === "before attach and a provider edit") {
        await host.service.providerManualModelsAdd({
          instanceId: remote.providerId,
          models: [{ name: "another-model" }],
          setActiveModel: false,
        });
      }
      assert.equal(host.modelRequests.length, 1);
      assert.equal(host.bundle(sessionId).runtime?.isBusy(), true);
      assert.equal(host.modelRequests[0]?.reasoning_effort, "high");
      assert.deepEqual(store.getSession(sessionId)?.modelRef?.options, { effort: "high" });
      await assert.rejects(() => host.service.switchPaneModel({ sessionId, modelRef: foreground }));
      assert.deepEqual((await page.poll()).config.activeModel, remote);
    } finally {
      release();
    }
    const since = host.rpcCalls.length;
    const bundle = await host.settle(sessionId);
    assert.equal(bundle.messages.at(-1)?.content, "Original response");
    assert.deepEqual(
      host.rpc("session.replaceConfig", since).map(({ params }) => params.sessionId),
      [sessionId],
    );
    assert.equal(store.getSession(sessionId)?.modelRef?.options, undefined);
    assert.equal(store.getSession(sessionId)?.modelRef?.name, remote.name);
    assert.deepEqual((await host.service.poll()).config.activeModel, foreground);
    await host.turn("Apply the new preference", sessionId);
    assert.equal(host.modelRequests.at(-1)?.reasoning_effort, "low");
  },
);

test("editing the foreground model leaves a busy remote model and its queue alone", async () => {
  const { host, sessionId } = await openRemoteThread();
  const { started, release } = holdReply(host);
  await host.service.submitUserTurn({ sessionId, text: "First" });
  const since = host.rpcCalls.length;
  try {
    await started;
    assert.equal(host.modelRequests.length, 1);
    await host.service.submitUserTurn({ sessionId, text: "Second" });
    await host.service.providerModelsUpdatePreferences({
      instanceId: foreground.providerId,
      modelName: foreground.name,
      patch: { effort: "high" },
    });
  } finally {
    release();
  }
  await host.settle(sessionId);
  assert.deepEqual(
    host.modelRequests.map((request) => request.model),
    [remote.name, remote.name],
  );
  assert.deepEqual(
    host.rpc("session.replaceConfig", since).map(({ params }) => params.sessionId),
    [host.snapshot.activeSession?.sessionId],
  );
  assert.equal((await host.service.poll()).conversation.messages.length, 0);
});

test("a generation extension change reaches other viewers even during a turn", async () => {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  const id = "built-in/image-generate";
  await host.service.installBuiltInExtension({ id });
  const { started, release } = holdReply(host);
  const frames: boolean[] = [];
  const unsubscribe = host.service.subscribeDreamUpdates((snapshot) => {
    const operation = snapshot.extensionsList?.find((item) => item.id === id);
    if (operation) frames.push(operation.enabled);
  });
  onTestFinished(unsubscribe);
  try {
    await host.service.submitUserTurn({ text: "Finish this request" });
    await started;
    await host.service.setExtensionEnabled({ id, enabled: false });
    assert.equal(frames.at(-1), false);
  } finally {
    release();
  }
  const bundle = await host.settle();
  assert.equal(bundle.messages.at(-1)?.content, "Original response");
  frames.length = 0;
  await host.service.setExtensionEnabled({ id, enabled: true });
  assert.equal(frames.at(-1), true);
});
