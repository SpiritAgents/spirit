import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";

import { startDaemonHost } from "./daemon-host-harness.js";

async function reconnectFixture() {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const unblock = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = await startDaemonHost({
    model: async (_request, index) => {
      if (index !== 0) return { text: "Second reply" };
      entered();
      await unblock;
      return { text: "First reply" };
    },
  });
  onTestFinished(() => {
    release();
    return host.close();
  });

  const sessionId = host.snapshot.activeSession!.sessionId;
  const reconnect = (baseUrl: string) =>
    host.service.providerConnect({
      extensionId: "built-in/custom",
      providerId: "custom",
      instanceId: "fixture",
      config: { protocol: "chat-completions", baseUrl },
      manualModels: [{ name: "fixture-model" }],
      skipTestConnection: true,
      primeCatalog: false,
    });
  const start = async () => {
    await host.service.submitUserTurn({ text: "First turn" });
    await started;
    assert.match(host.modelRequestUrls[0]!, /^https:\/\/fixture\.invalid\/v1\//);
    const since = host.rpcCalls.length;
    return () => host.rpc("session.replaceConfig", since).map(({ params }) => params.sessionId);
  };
  const finish = async () => {
    release();
    const bundle = await host.settle(sessionId);
    assert.equal(bundle.messages.at(-1)?.content, "First reply");
  };
  return { host, sessionId, reconnect, start, finish };
}

test("busy provider edits leave the current response intact and apply the latest endpoint once", async () => {
  const { host, sessionId, reconnect, start, finish } = await reconnectFixture();
  const activeModel = { providerId: "fixture", name: "fixture-model" };
  const since = host.rpcCalls.length;
  await host.service.updateConfig({ activeModel, systemNotifications: false });
  assert.deepEqual(host.rpc("session.replaceConfig", since), []);

  const rebound = await start();
  await reconnect("https://intermediate.invalid/v1");
  await host.service.providerModelsUpdatePreferences({
    instanceId: "fixture",
    modelName: "fixture-model",
    patch: { effort: "high" },
  });
  await reconnect("https://latest.invalid/v1");
  await host.service.updateConfig({ activeModel, systemNotifications: true });
  assert.deepEqual(rebound(), []);
  await finish();
  assert.deepEqual(rebound(), [sessionId]);

  await host.turn("Second turn");
  assert.equal(host.modelRequestUrls.length, 2);
  assert.match(host.modelRequestUrls[1]!, /^https:\/\/latest\.invalid\/v1\//);
});

test.each(["before", "after"])(
  "finishes a busy turn in the background when switching panes %s reconnect",
  async (timing) => {
    const { host, sessionId, reconnect, start, finish } = await reconnectFixture();
    const other = await host.service.beginSplitPaneSession({ paneId: "other" });
    const focusOther = () => host.service.focusPaneSession({ sessionId: other.sessionId });
    if (timing === "after") {
      await focusOther();
      await host.service.focusPaneSession({ sessionId });
    }
    const rebound = await start();
    if (timing === "before") await focusOther();
    await reconnect("https://rebound.invalid/v1");
    if (timing === "after") await focusOther();
    assert.ok(!rebound().includes(sessionId));

    await finish();
    assert.deepEqual(
      rebound().filter((id) => id === sessionId),
      [sessionId],
    );

    await host.service.focusPaneSession({ sessionId });
    await host.turn("Second turn", sessionId);
    assert.equal(host.modelRequestUrls.length, 2);
    assert.match(host.modelRequestUrls[1]!, /^https:\/\/rebound\.invalid\/v1\//);
  },
);

test("an idle thread of a browser page uses a changed provider for its next turn", async () => {
  const host = await startDaemonHost();
  onTestFinished(() => host.close());
  const page = host.page();
  await page.bootstrap();
  await page.invoke("submitUserTurn", { text: "First turn" });
  await host.settle(page.state.view.sessionId);
  await host.service.providerConnect({
    extensionId: "built-in/custom",
    providerId: "custom",
    instanceId: "fixture",
    config: { protocol: "chat-completions", baseUrl: "https://changed.invalid/v1" },
    manualModels: [{ name: "fixture-model" }],
    skipTestConnection: true,
    primeCatalog: false,
  });
  await page.invoke("submitUserTurn", { text: "Second turn" });
  await host.settle(page.state.view.sessionId);
  assert.match(host.modelRequestUrls.at(-1)!, /^https:\/\/changed\.invalid\/v1\//);
});
