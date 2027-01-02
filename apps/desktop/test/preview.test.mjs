import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { onTestFinished, test, vi } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config/schema";
import { PRODUCT_BUILD_ID } from "@spiritagent/product";
import {
  computeInstanceConfigHash,
  ProviderModelArchive,
} from "../../../packages/provider-host/dist/profile-archive.js";
import {
  registerInstance,
  unregisterInstance,
} from "../../../packages/server/dist/src/instance-registry.js";
import {
  acceptUpgrade,
  rejectUpgrade,
} from "../../../packages/server/dist/src/ws/websocket-server.js";
import { readRestart, waitForIdle, writeRestart } from "../scripts/preview-restart.mjs";
import { createSnapshot, pruneSnapshots } from "../scripts/preview-snapshot.mjs";
import {
  desktopEnvironment,
  handoff,
  parsePreviewArgs,
  preparePreviewRestart,
  previewCodeRoot,
  previewIdentity,
  previewStatus,
  seedPreview,
  stop,
} from "../scripts/preview.mjs";
import { createTempDir } from "./electron/fixtures/temp-dir.mjs";

vi.mock("node:child_process", async (original) => ({
  ...(await original()),
  spawnSync: vi.fn(),
}));

test("a preview follows the real checkout across branch changes and aliases", () => {
  const home = createTempDir();
  const other = createTempDir();
  const profile = previewIdentity(home, "feat/desktop/sidebar", home);
  const alias = path.join(other, "alias");
  symlinkSync(home, alias, "junction");
  assert.equal(previewIdentity(alias, "fix/desktop/layout", home).root, profile.root);
  assert.notEqual(previewIdentity(other, "feat/desktop/sidebar", home).root, profile.root);
  assert.match(profile.name, /Sidebar/);
});

test("the primary checkout uses daily storage on any branch and never imports a snapshot", async () => {
  const home = createTempDir();
  const other = createTempDir();
  const alias = path.join(other, "alias");
  symlinkSync(home, alias, "junction");
  const local = previewIdentity(alias, "feat/desktop/window", home, home);
  assert.equal(local.local, true);
  assert.equal(local.name, "Spirit");
  assert.equal(previewIdentity(other, "main", home, home).local, false);
  await seedPreview(local, home);
  assert.equal(existsSync(local.data), false);
});

test("a linked worktree with --daily uses daily storage while keeping its labeled window name", async () => {
  const primary = createTempDir();
  const worktree = createTempDir();
  const daily = previewIdentity(worktree, "feat/desktop/daily-preview", primary, primary, {
    daily: true,
  });
  assert.equal(daily.local, true);
  assert.match(daily.name, /^Spirit Daily Preview /);
  await seedPreview(daily, primary);
  assert.equal(existsSync(daily.data), false);
});

test("parsePreviewArgs accepts --daily for start and rejects invalid flags or actions", () => {
  assert.deepEqual(parsePreviewArgs(["start"]), { action: "start", id: undefined, daily: false });
  assert.deepEqual(parsePreviewArgs(["start", "--daily"]), {
    action: "start",
    id: undefined,
    daily: true,
  });
  assert.deepEqual(parsePreviewArgs(["start", "--", "--daily"]), {
    action: "start",
    id: undefined,
    daily: true,
  });
  assert.deepEqual(parsePreviewArgs(["handoff", "build"]), {
    action: "handoff",
    id: "build",
    daily: false,
  });
  assert.throws(() => parsePreviewArgs(["status", "--daily"]), /only supported with start/);
  assert.throws(() => parsePreviewArgs(["stop", "--daily"]), /only supported with start/);
  assert.throws(() => parsePreviewArgs(["start", "--unknown"]), /Unknown preview option/);
  assert.throws(() => parsePreviewArgs(["start", "a", "b"]), /Unexpected preview argument/);
});

test("first launch seeds model and language preferences once without granting workspace permissions", async () => {
  const home = createTempDir();
  const profile = previewIdentity(home, "", home);
  mkdirSync(profile.root, { recursive: true });
  const model = { providerId: "local", name: "model" };
  const provider = { id: "local", extensionId: "local", provider: "test", config: {} };
  const config = {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: [provider],
    activeModel: model,
    uiLocale: "en-US",
    permission: { shell: "allow" },
    webHost: { enabled: true },
    recentWorkspaces: [home],
  };
  const source = path.join(home, "config.json");
  writeFileSync(source, JSON.stringify(config));
  const archive = new ProviderModelArchive(home);
  const original = {
    instanceId: provider.id,
    extensionId: provider.extensionId,
    provider: provider.provider,
    configHash: computeInstanceConfigHash(provider),
    credentialFingerprint: "fixture",
    fetchedAtUnixMs: 100,
    ttlMs: 200,
    models: [{ name: "model", capabilities: ["languageModel"] }],
  };
  await archive.write(original);
  await archive.write({ ...original, instanceId: "unrelated" });
  await seedPreview(profile, home);
  const snapshot = new ProviderModelArchive(profile.data);
  assert.deepEqual(
    (await snapshot.read("local", "fixture", original.configHash)).models,
    original.models,
  );
  assert.equal(await snapshot.read("unrelated"), undefined);
  assert.equal(await snapshot.read("local", "different"), undefined);
  await archive.write({ ...original, models: [] });
  writeFileSync(source, JSON.stringify({ ...config, uiLocale: "fr" }));
  await seedPreview(profile, home);
  assert.deepEqual((await snapshot.read("local")).models, original.models);
  await snapshot.delete("local");
  assert.deepEqual((await archive.read("local")).models, []);
  const target = path.join(profile.data, "config.json");
  const copy = JSON.parse(readFileSync(target, "utf8"));
  assert.deepEqual(copy.providers, [provider]);
  assert.deepEqual(copy.activeModel, model);
  assert.equal(copy.uiLocale, "en-US");
  assert.equal(copy.permission, undefined);
  assert.equal(copy.webHost, undefined);
  assert.ok(!copy.recentWorkspaces.includes(home));
  if (process.platform !== "win32") assert.equal(statSync(target).mode & 0o777, 0o600);
});

const checkout = path.resolve(import.meta.dirname, "../../..");

function previewCommands(profile, root = checkout) {
  const main = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8" })
    .split("\0")[0]
    .slice("worktree ".length);
  const executable = path.join(
    main,
    "apps/desktop/.dev-electron/Spirit.app/Contents/MacOS/Electron",
  );
  const entry = path.join(root, "apps/desktop/dist-electron/electron/main.js");
  const server = path.join(root, "packages/server/dist/src/entry.js");
  return {
    desktop: `${executable} ${entry} --spirit-preview=${profile.root}`,
    daemon: `${executable} ${server} serve`,
  };
}

test("stale PID records cannot target another checkout or a normal Desktop process", () => {
  const home = createTempDir();
  const profile = previewIdentity(home, "main", home);
  const { desktop } = previewCommands(profile);
  const match = (command) => previewCodeRoot(command, profile, "desktop");
  assert.equal(match(desktop), checkout);
  assert.equal(match(desktop.replace(profile.root, "/another/profile")), undefined);
  assert.equal(match(desktop.split(" --spirit-preview=")[0]), undefined);
  const build = path.join(profile.root, "builds", "20260101000000000");
  assert.equal(match(previewCommands(profile, build).desktop), build);
  const elsewhere = path.join(profile.root, "elsewhere");
  assert.equal(match(previewCommands(profile, elsewhere).desktop), undefined);
});

function mockProcesses(commands) {
  spawnSync.mockImplementation((_, args) => ({
    status: 0,
    stdout: args.includes("-axww")
      ? Object.entries(commands)
          .map(([pid, command]) => `${pid} ${command}\n`)
          .join("")
      : (commands[args[2]] ?? "unrelated"),
  }));
}

async function previewFixture({ respond = true } = {}) {
  const home = createTempDir();
  const profile = previewIdentity(home, "main", home);
  const commands = previewCommands(profile);
  const host = "127.0.0.1";
  const health = { ok: true, productBuildId: PRODUCT_BUILD_ID, instanceId: "preview", pid: 42 };
  const server = createServer();
  server.on("upgrade", (req, socket) => {
    if (req.url !== "/?token=fixture") return rejectUpgrade(socket, 401, "Unauthorized");
    const connection = acceptUpgrade(req, socket);
    connection.on("message", (data) => {
      const { id, method } = JSON.parse(data);
      if (respond && method === "server.health") {
        connection.send(JSON.stringify({ jsonrpc: "2.0", id, result: health }));
      }
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, host, resolve));
  onTestFinished(() => server.close());
  const record = {
    instanceId: health.instanceId,
    pid: health.pid,
    host,
    port: server.address().port,
    version: "test",
    startedAt: new Date().toISOString(),
  };
  await registerInstance(profile.data, record);
  writeFileSync(path.join(profile.data, "server.token"), "fixture");
  writeFileSync(
    path.join(profile.root, "desktop.json"),
    JSON.stringify({ pid: 41, rendererPid: 44 }),
  );
  const stopped = [];
  const running = { 41: commands.desktop, 42: commands.daemon };
  mockProcesses(running);
  const signals = [];
  const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (stopped.includes(pid)) throw new Error("Process exited");
    if (signal) {
      stopped.push(pid);
      signals.push(signal);
    }
    return true;
  });
  onTestFinished(() => kill.mockRestore());
  return { profile, record, health, stopped, signals, running };
}

test("stop authenticates the preview daemon and skips unrelated live PIDs", async () => {
  const { profile, record, stopped } = await previewFixture();
  await registerInstance(profile.data, { ...record, instanceId: "stale", pid: 43 });
  await stop(profile);
  assert.deepEqual(stopped, [41, 42]);
});

async function localPreviewFixture() {
  const fixture = await previewFixture();
  const { profile } = fixture;
  profile.local = true;
  writeFileSync(
    path.join(profile.root, "desktop.json"),
    JSON.stringify({ pid: 41, local: true, rendererPid: 44 }),
  );
  mockProcesses({ 41: previewCommands(profile).desktop, 44: "helper --type=renderer" });
  return fixture;
}

test("local readiness follows renderer bootstrap and stop leaves the shared daemon untouched", async () => {
  const { profile, stopped } = await localPreviewFixture();
  const status = await previewStatus(profile);
  assert.equal(status.status, "ready");
  assert.equal(status.data, "daily");
  await stop(profile);
  assert.deepEqual(stopped, [41]);
});

test("status and stop without --daily handle a linked worktree running in daily mode", async () => {
  const { profile, stopped } = await localPreviewFixture();
  // Simulate default linked-worktree identity (local=false) querying a daily preview (desktop.local=true).
  const linked = { ...profile, local: false };
  const status = await previewStatus(linked);
  assert.equal(status.status, "ready");
  assert.equal(status.data, "daily");
  await stop(linked);
  assert.deepEqual(stopped, [41]);
});

test("switching from an isolated preview to --daily stops the previous private daemon", async () => {
  const { profile, stopped } = await previewFixture();
  const daily = { ...profile, local: true };
  await stop(daily);
  assert.deepEqual(stopped, [41, 42]);
});

test("local restart waits for the original registration and ignores a new server", async () => {
  const { profile, stopped, record } = await localPreviewFixture();
  const daily = createTempDir();
  await registerInstance(daily, record);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  let finished = false;
  const restart = preparePreviewRestart(profile, daily).then(() => {
    finished = true;
  });
  await vi.waitFor(() => assert.deepEqual(stopped, [41]));
  await registerInstance(daily, { ...record, instanceId: "replacement", pid: 43 });
  assert.equal(finished, false);
  await unregisterInstance(daily, record.instanceId);
  await restart;
  assert.equal(warn.mock.calls.length, 0);
  assert.deepEqual(stopped, [41]);
});

test("local restart warns and leaves a busy shared daemon running after the deadline", async () => {
  const { profile, stopped, record } = await localPreviewFixture();
  const daily = createTempDir();
  await registerInstance(daily, record);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  await preparePreviewRestart(profile, daily, 0);
  assert.equal(warn.mock.calls.length, 1);
  assert.deepEqual(stopped, [41]);
});

test("stop can replace an authenticated preview from a previous product build", async () => {
  const { profile, health, stopped } = await previewFixture();
  health.productBuildId = "previous-build";
  await stop(profile);
  assert.deepEqual(stopped, [41, 42]);
});

test.each([{ instanceId: "another" }, { pid: 43 }, { productBuildId: "previous-build", pid: 43 }])(
  "a reused daemon command cannot authorize a signal with mismatched health %j",
  async (mismatch) => {
    const { profile, health, stopped } = await previewFixture();
    Object.assign(health, mismatch);
    await stop(profile);
    assert.deepEqual(stopped, [41]);
  },
);

test("failed authentication leaves the existing window and daemon running", async () => {
  const { profile, stopped } = await previewFixture();
  writeFileSync(path.join(profile.data, "server.token"), "invalid");
  await assert.rejects(stop(profile), /Cannot verify preview daemon/);
  assert.deepEqual(stopped, []);
});

test("a stalled health handshake times out before closing the window", async () => {
  const { profile, stopped } = await previewFixture({ respond: false });
  await assert.rejects(stop(profile), (error) => /timed out/.test(error.cause?.message));
  assert.deepEqual(stopped, []);
});

test("a Desktop that crashed while loading is replaced although it never published its status", async () => {
  const { profile, stopped, signals, running } = await previewFixture();
  mockProcesses({ 42: running[42], 45: running[41] });
  assert.equal((await previewStatus(profile)).status, "starting");
  await stop(profile);
  assert.deepEqual(stopped, [45, 42]);
  assert.deepEqual(signals, ["SIGKILL", "SIGTERM"]);
});

function checkoutFixture() {
  const checkout = createTempDir();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    writeFileSync(path.join(checkout, file), text);
  };
  write("node_modules/.pnpm/lock.yaml", "lock");
  write("node_modules/library/index.js", "export default 1;");
  write("node_modules/hoisted/index.js", 'export { default } from "library";');
  write("node_modules/hoisted/package.json", '{"type":"module","exports":"./index.js"}');
  write("node_modules/library/package.json", '{"type":"module","exports":"./index.js"}');
  write("packages/tool/package.json", '{"type":"module","exports":"./dist/index.js"}');
  write("packages/tool/dist/index.js", 'export { default } from "hoisted";');
  write("packages/tool/.cache/large", "cache");
  write("apps/desktop/package.json", '{"type":"module"}');
  write("apps/desktop/dist-electron/main.js", 'export { default } from "@spiritagent/tool";');
  const scope = path.join(checkout, "apps/desktop/node_modules/@spiritagent");
  mkdirSync(scope, { recursive: true });
  // Junctions on Windows are always absolute, so only POSIX links stay inside the snapshot.
  symlinkSync("../../../../packages/tool", path.join(scope, "tool"), "dir");
  return { checkout, write };
}

test.skipIf(process.platform === "win32")(
  "a snapshot keeps working after a build removes the checkout output",
  async () => {
    const { checkout } = checkoutFixture();
    const profile = { root: createTempDir() };
    const root = await createSnapshot(profile, checkout);
    rmSync(path.join(checkout, "packages/tool/dist"), { recursive: true });
    rmSync(path.join(checkout, "node_modules"), { recursive: true });
    const entry = path.join(root, "apps/desktop/dist-electron/main.js");
    assert.equal((await import(pathToFileURL(entry).href)).default, 1);
    assert.equal(existsSync(path.join(root, "packages/tool/.cache")), false);
  },
);

test.skipIf(process.platform === "win32")(
  "pruning keeps the listed builds, builds in use and their dependencies",
  async () => {
    const { checkout, write } = checkoutFixture();
    const profile = { root: createTempDir() };
    const [unused, inUse] = [
      await createSnapshot(profile, checkout, new Date(1)),
      await createSnapshot(profile, checkout, new Date(2)),
    ];
    write("node_modules/.pnpm/lock.yaml", "changed");
    const current = await createSnapshot(profile, checkout, new Date(3));
    const modules = () => readdirSync(path.join(profile.root, "modules")).length;
    mockProcesses({ 41: `node ${inUse}/packages/server/dist/src/entry.js serve` });
    await pruneSnapshots(profile, [current]);
    assert.deepEqual([unused, inUse, current].map(existsSync), [false, true, true]);
    assert.equal(modules(), 2);
    mockProcesses({});
    await pruneSnapshots(profile, [current]);
    assert.deepEqual([inUse, current].map(existsSync), [false, true]);
    assert.equal(modules(), 1);
  },
);

test("a restart waits through queued prompts and stops waiting when it is replaced or closed", async () => {
  const wait = (samples, isCurrent = () => true) =>
    waitForIdle({ isCurrent, activeThreads: async () => samples.shift(), intervalMs: 0 });
  const samples = [1, 0, 2, 0, 0, 5];
  assert.equal(await wait(samples), true);
  assert.deepEqual(samples, [5]);
  assert.equal(await wait([1, undefined]), false);
  let checks = 0;
  assert.equal(await wait([1, 1, 1], () => ++checks < 2), false);
});

test("Desktop starts without the variables that a Spirit shell adds", () => {
  const PATH = ["/bundled/rg", "/usr/bin"].join(path.delimiter);
  const env = desktopEnvironment({
    ELECTRON_RUN_AS_NODE: "1",
    SPIRIT_THREAD_ID: "thread",
    SPIRIT_RG_PATH: "/bundled/rg/rg",
    SPIRIT_RG_BIN_DIR: "/bundled/rg",
    PATH,
    PROVIDER_KEY: "kept",
  });
  assert.deepEqual(env, { PATH: "/usr/bin", PROVIDER_KEY: "kept" });
});

test("closing Spirit cancels its pending restart even while the daemon still runs", async () => {
  const { profile, running, stopped } = await previewFixture();
  mockProcesses({ 42: running[42] });
  const request = { id: "build", status: "waiting", root: "/build", threads: ["thread"] };
  await writeRestart(profile, { ...request, desktop: true });
  await handoff(profile, "build");
  assert.equal(readRestart(profile), undefined);
  assert.deepEqual(stopped, []);
});

test("a restart whose process is gone is reported as failed and forgets its threads", async () => {
  const { profile, running } = await previewFixture();
  const request = { id: "build", status: "waiting", root: "/build", threads: ["thread"], pid: 46 };
  await writeRestart(profile, request);
  mockProcesses({ ...running, 46: "node preview.mjs handoff build" });
  assert.deepEqual((await previewStatus(profile)).restart, request);
  mockProcesses(running);
  const { restart } = await previewStatus(profile);
  assert.equal(restart.status, "failed");
  assert.equal(restart.threads, undefined);
});

test("a daemon that hangs is stopped without an answer only if it runs from a snapshot", async () => {
  const { profile, stopped, running } = await previewFixture({ respond: false });
  await assert.rejects(stop(profile), /Cannot verify preview daemon/);
  assert.deepEqual(stopped, []);
  const build = path.join(profile.root, "builds", "20260101000000000");
  mockProcesses({ ...running, 42: previewCommands(profile, build).daemon });
  await stop(profile);
  assert.deepEqual(stopped, [41, 42]);
});
