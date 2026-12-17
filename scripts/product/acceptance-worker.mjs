import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [artifact, fixture, sessionId, expectedDataDir] = process.argv.slice(2);
const productUrl = pathToFileURL(artifact).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@spiritagent/product") return { url: productUrl, shortCircuit: true };
    return next(specifier, context);
  },
});
const { product, PRODUCT_BUILD_ID } = await import(productUrl);
const { quality } = product;
const workspaceRoot = path.join(fixture, "workspace");
const { resolveSpiritDataDir, createConfigStore, loadSpiritConfig } =
  await import("../../packages/config/dist/index.js");
const desktop = await import("../../packages/sessions/dist/host/storage.js");
const { configureElectronProductStorage } =
  await import("../../apps/desktop/dist-electron/electron/product-storage.js");
const { localizedTestFields } =
  await import("../../packages/extension-toolkit/dist/test-localization.js");
const {
  createFileExtensionStateStore,
  personalRegistryRoot,
  readPersonalMarketplaceIndex,
  upsertPersonalRegistryEntry,
} = await import("../../packages/extensions/dist/index.js");
const { createHostAutomationStore, createHostDreamStore } =
  await import("../../packages/automations/dist/index.js");
const { createMcpConfigSource, evaluateWorkspaceMcpTrustGate, applyWorkspaceMcpTrustDecision } =
  await import("../../packages/mcp/dist/index.js");
const { DesktopMessageTimeline } =
  await import("../../packages/sessions/dist/host/message-timeline.js");
const { normalizeTimelineSnapshotForPersistence } =
  await import("../../packages/sessions/dist/host/chat-schema.js");
const { createSessionTranscriptWriter } =
  await import("../../packages/sessions/dist/transcript.js");
const { startDaemon } = await import("../../packages/server/dist/src/daemon.js");
const { DaemonExtensionRuntime } =
  await import("../../packages/server/dist/src/extension-runtime.js");
const { ServerRpcClient, ProductBuildMismatchError } =
  await import("../../packages/server/dist/src/client.js");
const { readCurrentToken } = await import("../../packages/server/dist/src/auth-token.js");
const { listInstances } = await import("../../packages/server/dist/src/instance-registry.js");

const dataDir = resolveSpiritDataDir();
assert.equal(dataDir, expectedDataDir);
assert.equal(desktop.spiritDataDir(), expectedDataDir);
assert.equal(loadSpiritConfig(dataDir), undefined);
const context = { spiritDataDir: dataDir, workspaceRoot };
const uiLocale = quality === "stable" ? "en" : "zh-CN";
const dreams = { spiritDataDir: dataDir, scope: { workspaceRoot, gitBranch: "fixture" } };
const llmHistory = [{ role: "user", content: [{ type: "text", text: quality }] }];
const settings = createFileExtensionStateStore(context);
const timeline = new DesktopMessageTimeline({ allocateMessageId: () => 1 });
timeline.beginUserTurn(quality);
const desktopMessageTimeline = normalizeTimelineSnapshotForPersistence(timeline.snapshot());

async function verifyWorkspaceTrust() {
  const source = createMcpConfigSource(dataDir, workspaceRoot);
  const untrusted = source.read(true);
  assert.equal(untrusted.user.servers.user.transport.command, quality);
  assert.deepEqual(untrusted.workspace.servers, {});
  const gate = await evaluateWorkspaceMcpTrustGate(context);
  assert.equal(gate.status, "needsPrompt");
  await applyWorkspaceMcpTrustDecision({
    ...context,
    contentHash: gate.mcp.contentHash,
    decision: "alwaysTrust",
  });
  assert.equal(source.read(true).workspace.servers.shared.transport.command, "shared");
}

async function verifyWorkspace(client) {
  const metadata = await client.call("host.loadCliMetadata", { workspaceRoot });
  const expected = ["generic", "shared", quality].sort();
  assert.deepEqual(
    metadata.ruleEntries
      .filter((entry) => entry.enabled)
      .map((entry) => entry.content)
      .sort(),
    expected,
  );
  assert.deepEqual(
    metadata.skillEntries
      .map((entry) => entry.source.name)
      .filter((name) => name.startsWith("fixture-"))
      .sort(),
    expected.map((name) => "fixture-" + name),
  );
  const hooks = await client.call("host.listHookEntries", { workspaceRoot });
  assert.deepEqual(Object.fromEntries(hooks.map((entry) => [entry.scope, entry.command])), {
    user: quality,
    workspace: "shared",
  });
  const tasks = await client.call("host.listWorkspaceTasks", { workspaceRoot });
  assert.equal(tasks.trustStatus, "needsPrompt");
  assert.deepEqual(
    tasks.items.map((item) => item.label),
    [quality],
  );
}

async function verifyPersistence(client) {
  assert.equal((await desktop.loadConfig()).uiLocale, uiLocale);
  assert.deepEqual(await createFileExtensionStateStore(context).loadSettings("fixture"), {
    quality,
  });
  assert.equal(personalRegistryRoot(dataDir), path.join(dataDir, "marketplaces", "personal"));
  const marketplace = await readPersonalMarketplaceIndex(dataDir);
  assert.deepEqual(
    marketplace.extensions.map((entry) => entry.name),
    [quality],
  );
  assert.deepEqual(
    (await createHostAutomationStore(dataDir).listSummaries()).map((item) => item.title),
    [quality],
  );
  assert.deepEqual(
    (await createHostDreamStore(dreams).list()).map((item) => item.summary),
    [quality],
  );

  const stored = await client.call("session.loadStored", { sessionId });
  assert.deepEqual(stored.llmHistory, llmHistory);
  assert.deepEqual(stored.desktopMessageTimeline, desktopMessageTimeline);
  assert.equal(
    stored.transcriptPath,
    path.join(dataDir, "sessions", sessionId, "transcript.jsonl"),
  );
  const transcript = await readFile(stored.transcriptPath, "utf8");
  assert.deepEqual(JSON.parse(transcript), llmHistory[0]);
  const { todos } = await client.call("host.listSessionTodos", { sessionId });
  assert.deepEqual(
    todos.map((item) => item.title),
    [quality],
  );
  assert.ok((await stat(path.join(dataDir, "sessions.db"))).isFile());
}

async function verifyPeer(peer, token) {
  const peerToken = await readCurrentToken(peer.dataDir);
  assert.notEqual(token, peerToken);
  const wrongToken = new ServerRpcClient({ url: peer.url, token });
  const wrongProduct = new ServerRpcClient({ url: peer.url, token: peerToken });
  try {
    await assert.rejects(
      wrongToken.connect(),
      (error) => !(error instanceof ProductBuildMismatchError),
    );
    await assert.rejects(wrongProduct.connect(), ProductBuildMismatchError);
  } finally {
    wrongToken.close();
    wrongProduct.close();
  }
}

const appData = path.join(fixture, "electron");
const paths = {};
configureElectronProductStorage({
  setName: (name) => assert.equal(name, product.name),
  getPath: () => appData,
  setPath: (kind, value) => {
    paths[kind] = value;
  },
});
assert.equal(paths.userData, path.join(appData, product.name));
assert.equal(paths.sessionData, paths.userData);

await verifyWorkspaceTrust();
await createConfigStore({ dataDir }).update((current) => ({ ...current, uiLocale }));
await settings.saveSettings("fixture", { quality });
await upsertPersonalRegistryEntry(dataDir, {
  name: quality,
  version: "1.0.0",
  source: "./extensions/" + quality,
  ...localizedTestFields(quality),
  manifest: { supportedHosts: ["desktop"] },
});
await createHostAutomationStore(dataDir).create({
  title: quality,
  overview: "Disabled fixture",
  enabled: false,
  trigger: { kind: "time", schedule: { kind: "hourly" } },
  workspaceRoot,
  modelRef: { providerId: "fixture", name: "fixture" },
});
await createHostDreamStore(dreams).record({ title: "Fixture", summary: quality });
const extensionRuntime = new DaemonExtensionRuntime({
  spiritDataDir: dataDir,
  stateStore: settings,
  builtInRegistryRoot: path.join(fixture, "built-in"),
});
// Daemon startup logs seeding errors and continues, so surface them here.
await extensionRuntime.ensureSeeded();
const daemon = await startDaemon({
  dataDir,
  version: "0.0.0-fixture",
  idleExitGraceMs: null,
  extensionRuntime,
});
const token = await readCurrentToken(dataDir);
const own = new ServerRpcClient({ url: daemon.url, token });
try {
  await own.connect();
  await own.call("server.initialize", { clientKind: "cli", clientId: quality, workspaceRoot });
  await verifyWorkspace(own);
  await own.call("session.importStored", {
    sessionId,
    workspaceRoot,
    title: quality,
    desktopMessageTimeline,
    archive: { messages: [], assistantAux: [], llmHistory },
  });
  await createSessionTranscriptWriter(dataDir).appendSession({ sessionId, messages: llmHistory });
  await own.call("host.replaceSessionTodos", {
    sessionId,
    records: [{ id: "fixture", title: quality, status: "pending" }],
  });
  process.send({ quality, buildId: PRODUCT_BUILD_ID, dataDir, url: daemon.url });
  const [message] = await once(process, "message");
  if (message.type === "peer") {
    await verifyPeer(message.peer, token);
    assert.deepEqual(
      (await listInstances(dataDir)).map((entry) => entry.instanceId),
      [daemon.instanceId],
    );
    await verifyPersistence(own);
    process.send("verified");
    await once(process, "message");
  }
} finally {
  own.close();
  await daemon.close();
  process.disconnect();
}
