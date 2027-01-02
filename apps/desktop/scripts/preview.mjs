import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { resolveSpiritDataDir } from "@spiritagent/config/data-paths";
import { loadSpiritConfig, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config/schema";
import { withFileWriteLock } from "@spiritagent/config/write-lock";
import { product } from "@spiritagent/product";

import {
  computeInstanceConfigHash,
  ProviderModelArchive,
} from "../../../packages/provider-host/dist/profile-archive.js";
import { readCurrentToken } from "../../../packages/server/dist/src/auth-token.js";
import { ServerRpcClient } from "../../../packages/server/dist/src/client.js";
import {
  isProcessAlive,
  listInstances,
} from "../../../packages/server/dist/src/instance-registry.js";
import { brandedAppPath, devElectronDir, brandedMacExecutable } from "./dev-electron-bundle.mjs";
import { generateBrandAssets } from "./gen-brand-assets.mjs";
import {
  ancestorPids,
  clearRestart,
  readRestart,
  spawnHandoff,
  waitForIdle,
  writeRestart,
} from "./preview-restart.mjs";
import { createSnapshot, isSnapshot, pruneSnapshots } from "./preview-snapshot.mjs";

const require = createRequire(import.meta.url);
const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = realpathSync(path.resolve(desktopRoot, "../.."));
const desktopEntry = (root) => path.join(root, "apps/desktop/dist-electron/electron/main.js");
const serverEntry = (root) => path.join(root, "packages/server/dist/src/entry.js");
const previewServer = (root) => path.join(root, "apps/desktop/scripts/preview-server.mjs");

// Git lists the main worktree first, even when it has a feature branch checked out.
const mainWorktree = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
  cwd: repoRoot,
  encoding: "utf8",
})
  .split("\0", 1)[0]
  .slice("worktree ".length);
const bundleDir = devElectronDir(path.join(mainWorktree, "apps/desktop"));
const sharedExecutable = brandedMacExecutable(bundleDir);

function checkSharedRuntime(root) {
  const app = brandedAppPath(bundleDir);
  if (!existsSync(app)) {
    throw new Error(`Prepare the signed development bundle in the main worktree first: ${app}`);
  }
  accessSync(sharedExecutable, constants.X_OK);
  accessSync(desktopEntry(root), constants.R_OK);
  accessSync(serverEntry(root), constants.R_OK);
  accessSync(path.join(root, "apps/web/dist/index.html"), constants.R_OK);
  const expected = require("electron/package.json").version;
  const actual = execFileSync(
    "/usr/bin/plutil",
    [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      "-o",
      "-",
      path.join(app, "Contents/Info.plist"),
    ],
    { encoding: "utf8" },
  ).trim();
  if (actual !== expected)
    throw new Error(
      `Shared Electron version ${actual} does not match ${expected}. Leave ${app} unchanged.`,
    );
  return app;
}

export function parsePreviewArgs(argv) {
  const positional = [];
  let daily = false;
  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg === "--daily") {
      daily = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown preview option: ${arg}`);
    }
    positional.push(arg);
  }
  const [action, id, ...extra] = positional;
  if (extra.length) {
    throw new Error(`Unexpected preview argument: ${extra[0]}`);
  }
  if (daily && action !== "start") {
    throw new Error("The --daily option is only supported with start");
  }
  return { action, id, daily };
}

export function previewIdentity(
  checkout,
  branch,
  home = homedir(),
  primary = mainWorktree,
  options = {},
) {
  const canonical = realpathSync(checkout);
  const isPrimary = canonical === realpathSync(primary);
  const local = isPrimary || Boolean(options.daily);
  const id = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const label = branch
    .split("/")
    .at(-1)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/(^| )\p{L}/gu, (word) => word.toUpperCase())
    .slice(0, 52);
  const name = isPrimary ? product.name : `${product.name} ${label || "Preview"} ${id.slice(0, 5)}`;
  const root = path.join(home, ".spirit-previews", id);
  // Keep tracking files separate from daily data, even for the primary checkout.
  return { id, name, root, local, data: path.join(root, "data") };
}

export async function seedPreview(profile, source) {
  if (profile.local || existsSync(path.join(profile.data, "config.json"))) return;
  const config = loadSpiritConfig(source);
  // Never import sessions, workspace history, permission grants, automations,
  // remote-control settings or the live Chromium profile.
  const seed = {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: config?.providers ?? [],
    activeModel: config?.activeModel,
    uiLocale: config?.uiLocale,
    translucency: config?.translucency,
    composerPredictions: config?.composerPredictions,
    onboardingCompleted: config?.onboardingCompleted,
    trayIcon: false,
    systemNotifications: false,
    recentWorkspaces: [repoRoot],
  };
  const ids = seed.providers.map((provider) => provider.id);
  const archives = new ProviderModelArchive(source);
  const snapshot = new ProviderModelArchive(profile.data);
  for (const provider of seed.providers) {
    const catalog = await archives.read(
      provider.id,
      undefined,
      computeInstanceConfigHash(provider),
    );
    if (
      catalog &&
      catalog.extensionId === provider.extensionId &&
      catalog.provider === provider.provider
    ) {
      await snapshot.write(catalog);
    }
  }
  await writeJsonAtomic(path.join(profile.root, "providers.json"), ids, { mode: 0o600 });
  // Provider config may contain inline credentials. Keep it outside the repository.
  await writeJsonAtomic(path.join(profile.data, "config.json"), seed, { mode: 0o600 });
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function commandFor(pid) {
  if (!isProcessAlive(pid)) return "";
  const result = spawnSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], {
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && isProcessAlive(pid)) throw new Error(`Cannot inspect process ${pid}`);
  return result.stdout.trim();
}

/** The snapshot (or checkout, for older previews) whose code a preview process runs. */
export function previewCodeRoot(command, profile, kind) {
  const prefix = `${sharedExecutable} `;
  // Older previews ran the server entry directly. Both still require authenticated ownership.
  const suffixes =
    kind === "desktop"
      ? [`${desktopEntry("/")} --spirit-preview=${profile.root}`]
      : [`${previewServer("/")} serve`, `${serverEntry("/")} serve`];
  const suffix = suffixes.find((value) => command.endsWith(value));
  if (!suffix || !command.startsWith(prefix)) return;
  const root = command.slice(prefix.length, -suffix.length);
  return root === repoRoot || isSnapshot(profile, root) ? root : undefined;
}

// A build that fails while loading shows an error dialog and never writes desktop.json.
// Find every Desktop of this preview by its command, so such a process can be replaced too.
function desktopProcesses(profile) {
  const { stdout, status, error } = spawnSync("/bin/ps", ["-axww", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (error) throw error;
  if (status !== 0) throw new Error("Cannot list processes");
  return stdout.split("\n").flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s+(.*?)\s*$/.exec(line) ?? [];
    const root = command && previewCodeRoot(command, profile, "desktop");
    return root ? { pid: Number(pid), root } : [];
  });
}

// A normal daemon in the main worktree can have exactly the same command.
// Verify the private registry entry over the preview's authenticated socket.
async function ownsDaemon(profile, { pid, instanceId, host, port }) {
  if (!previewCodeRoot(commandFor(pid), profile, "daemon")) return false;
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const token = await readCurrentToken(profile.data);
  if (!token) throw new Error("Cannot verify preview daemon without its private token");
  try {
    const health = await ServerRpcClient.probeHealth(
      { url: `ws://127.0.0.1:${port}`, token },
      2000,
    );
    return health?.ok === true && health.instanceId === instanceId && health.pid === pid;
  } catch (cause) {
    if (!isProcessAlive(pid)) return false;
    throw new Error(`Cannot verify preview daemon ${pid}`, { cause });
  }
}

function runningDesktop(profile) {
  const record = readJson(path.join(profile.root, "desktop.json"));
  const processes = desktopProcesses(profile);
  const running = processes.find(({ pid }) => pid === record?.pid) ?? processes[0];
  const desktop = running && running.pid === record?.pid ? record : undefined;
  return { running, desktop };
}

const activeProfile = (profile, desktop = runningDesktop(profile).desktop) =>
  desktop ? { ...profile, local: Boolean(desktop.local) } : profile;

export async function previewStatus(profile, polling = false) {
  const { running, desktop } = runningDesktop(profile);
  const local = desktop ? Boolean(desktop.local) : profile.local;
  const renderer = desktop && commandFor(desktop.rendererPid).includes("--type=renderer");
  let daemonPid;
  // While Desktop starts, its daemon may be registered but not ready to answer.
  const skipDaemon = local || (polling && !renderer);
  for (const record of skipDaemon ? [] : await listInstances(profile.data, { prune: false })) {
    // A daemon that is busy opening threads can miss a probe. The caller polls again.
    const owned = ownsDaemon(profile, record);
    if (await (polling ? owned.catch(() => false) : owned)) {
      daemonPid = record.pid;
      break;
    }
  }
  return {
    name: desktop?.name ?? profile.name,
    id: profile.id,
    data: running ? (local ? "daily" : "isolated") : undefined,
    // Daily previews publish their renderer after bootstrap with the shared server.
    status: renderer && (local || daemonPid) ? "ready" : running ? "starting" : "stopped",
    pid: running?.pid,
    rendererPid: desktop?.rendererPid,
    daemonPid,
    build: running && isSnapshot(profile, running.root) ? path.basename(running.root) : undefined,
    restart: restartStatus(profile),
  };
}

/** A request whose process is gone never runs, and its threads must not be resumed later. */
function restartStatus(profile) {
  const request = readRestart(profile);
  if (request?.status !== "waiting") return request;
  if (request.pid && commandFor(request.pid).endsWith(` handoff ${request.id}`)) return request;
  const { id, root } = request;
  return { id, root, status: "failed", error: "The restart process stopped" };
}

async function waitFor(check, failure, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error(failure);
}

/** Only this preview runs code from its snapshots, so a daemon there needs no answer to be stopped. */
async function canStopDaemon(profile, record) {
  try {
    return await ownsDaemon(profile, record);
  } catch (error) {
    const root = previewCodeRoot(commandFor(record.pid), profile, "daemon");
    if (root && isSnapshot(profile, root)) return true;
    throw error;
  }
}

export async function stop(profile) {
  const desktop = readJson(path.join(profile.root, "desktop.json"));
  // Fail before closing the window if a matching daemon cannot be authenticated.
  if (desktop && !(profile.local && desktop.local)) {
    for (const record of await listInstances(profile.data)) await canStopDaemon(profile, record);
  }
  for (const { pid } of desktopProcesses(profile)) {
    // A Desktop that never finished starting has nothing to save, and its error dialog blocks SIGTERM.
    const started = desktop?.pid === pid && desktop.rendererPid;
    process.kill(pid, started ? "SIGTERM" : "SIGKILL");
    await waitFor(() => !isProcessAlive(pid), "Preview Desktop did not quit");
  }
  // A legacy primary preview may still have a *private* daemon. Never inspect
  // or signal the shared daemon used by the daily Desktop and CLI.
  if (profile.local && (!desktop || desktop.local)) return;
  // Check again after Desktop exits, including any daemon registered during shutdown.
  for (const record of await listInstances(profile.data)) {
    if (!(await canStopDaemon(profile, record))) continue;
    const { pid } = record;
    process.kill(pid, "SIGTERM");
    const failure = "Preview daemon did not quit";
    await waitFor(() => !isProcessAlive(pid), failure).catch(async () => {
      // A daemon that hangs cannot handle SIGTERM and would block every later start.
      if (isProcessAlive(pid)) process.kill(pid, "SIGKILL");
      await waitFor(() => !isProcessAlive(pid), failure);
    });
  }
}

/** Returns false if a shared daemon stays open and keeps serving its previous build. */
export async function preparePreviewRestart(profile, serverDataDir, timeoutMs = 5_000) {
  if (!profile.local) {
    await stop(profile);
    return true;
  }

  // A new connection (even server.health) cancels the shared daemon's idle exit.
  // Observe the original registrations passively, ignoring any replacement.
  const registrations = () => listInstances(serverDataDir, { prune: false });
  const previous = new Set((await registrations()).map(({ instanceId }) => instanceId));
  await stop(profile);
  if (!previous.size) return true;

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = (await registrations()).filter(
      ({ instanceId, pid }) => previous.has(instanceId) && isProcessAlive(pid),
    );
    if (!remaining.length) return true;
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) {
      // Other clients and background tasks are entitled to keep the server alive.
      console.warn(
        `Shared Spirit server still running (PID ${remaining.map(({ pid }) => pid).join(", ")}). Desktop may reuse the previous backend build.`,
      );
      return false;
    }
    await delay(Math.min(timeLeft, 100));
  }
}

/** `open` passes its environment on. Remove what a Spirit shell adds, or Electron starts as plain Node. */
export function desktopEnvironment(source = process.env) {
  const {
    ELECTRON_RUN_AS_NODE: _node,
    SPIRIT_THREAD_ID: _thread,
    SPIRIT_RG_BIN_DIR: ripgrepDir,
    ...env
  } = source;
  if (ripgrepDir) {
    delete env.SPIRIT_RG_PATH;
    env.PATH = env.PATH?.split(path.delimiter)
      .filter((dir) => dir !== ripgrepDir)
      .join(path.delimiter);
  }
  return env;
}

function open(profile, root, { app, resume }) {
  const providers = profile.local
    ? []
    : (readJson(path.join(profile.root, "providers.json")) ?? []);
  const env = desktopEnvironment();
  const args = [
    "-ng",
    app,
    "--stderr",
    logFile(root),
    "--env",
    "VITE_DEV_SERVER_URL=",
    "--env",
    `PATH=${env.PATH}`,
    "--env",
    `SPIRIT_PREVIEW_WORKSPACE_ROOT=${repoRoot}`,
    "--env",
    `SPIRIT_PREVIEW_NAME=${profile.name}`,
    "--env",
    `SPIRIT_PREVIEW_PROVIDERS=${JSON.stringify(providers)}`,
    "--env",
    `SPIRIT_PREVIEW_SOURCE=${path.resolve(resolveSpiritDataDir())}`,
    "--env",
    `SPIRIT_PREVIEW_PRIMARY=${realpathSync(mainWorktree)}`,
    "--env",
    `SPIRIT_PREVIEW_DAILY=${profile.local ? "1" : "0"}`,
    "--env",
    `SPIRIT_PREVIEW_RESUME=${JSON.stringify(resume)}`,
    "--args",
    desktopEntry(root),
    `--spirit-preview=${profile.root}`,
  ];
  execFileSync("/usr/bin/open", args, { env });
}

const logFile = (root) => path.join(root, "desktop.log");

async function launch(profile, root, { timeoutMs = 90_000, ...options }) {
  open(profile, root, options);
  let started = false;
  return waitFor(
    async () => {
      const state = await previewStatus(profile, true);
      const current = state.build === path.basename(root);
      if (started && !current)
        throw new Error(`Preview quit while starting. Logs: ${logFile(root)}`);
      started ||= current;
      return current && state.status === "ready" && state;
    },
    `Preview is still starting. Check for a Keychain prompt and run pnpm run preview:desktop:status. Logs: ${logFile(root)}`,
    timeoutMs,
  );
}

const runningRoot = (profile) => desktopProcesses(profile)[0]?.root;

const serverDataDir = (profile) =>
  profile.local
    ? process.env.SPIRIT_SERVER_DATA_DIR?.trim() || path.resolve(resolveSpiritDataDir())
    : profile.data;

async function readHealth(profile, record) {
  const token = await readCurrentToken(serverDataDir(profile));
  const url = `ws://${record.host}:${record.port}`;
  const health = await ServerRpcClient.probeHealth({ url, token }, 2000);
  if (health.instanceId !== record.instanceId || health.pid !== record.pid)
    throw new Error(`Cannot verify preview daemon ${record.pid}`);
  return health;
}

// After a crash, an old record can name a process ID that something else uses now.
const daemons = async (profile) =>
  (await listInstances(serverDataDir(profile), { prune: false })).filter(({ pid }) =>
    / serve( |$)/.test(commandFor(pid)),
  );

/** Undefined once the preview is closed. A daemon that does not answer counts as busy. */
async function activeThreads(profile, { desktop }) {
  // Probing keeps the daemon alive after Desktop quits, so the daemon cannot tell that it closed.
  if (desktop && !runningRoot(profile)) return;
  const records = await daemons(profile);
  if (!desktop && !records.length) return;
  const counts = await Promise.all(
    records.map((record) =>
      readHealth(profile, record).then(
        (health) => health.activeThreads,
        () => 1,
      ),
    ),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}

/** Replace the running preview. The new Desktop resumes the threads that asked for it. */
async function replace(profile, { root, threads = [], unattended = false }) {
  const app = checkSharedRuntime(root);
  const previous = runningRoot(profile);
  const previousProfile = activeProfile(profile);
  const tryClose = () => preparePreviewRestart(profile, serverDataDir(profile));
  // Nobody is there to repeat an unattended restart if a process answers or quits slowly.
  const close = () => (unattended ? tryClose().catch(tryClose).catch(tryClose) : tryClose());
  const fresh = await close();
  const backend = fresh
    ? ""
    : " Another client kept the shared server open, so backend changes are not loaded yet.";
  const text = `The preview restarted on build ${path.basename(root)}.${backend} Continue where you left off.`;
  let state;
  try {
    // Leave time for a Keychain prompt only if someone can answer it.
    const timeoutMs = unattended ? 45_000 : 90_000;
    state = await launch(profile, root, { app, resume: { threads, text }, timeoutMs });
  } catch (error) {
    // Keep a slow start open for the person who asked for it. An unattended restart has to recover.
    const canRecover = previous && isSnapshot(profile, previous);
    if (!canRecover || (!unattended && runningRoot(profile))) throw error;
    await close();
    const text = `The new preview build did not start. The previous build is running again. Read ${logFile(root)} and fix the problem before you restart.`;
    await launch(previousProfile, previous, { app, resume: { threads, text } });
    throw error;
  }
  await pruneSnapshots(profile, [root, previous]).catch((error) => {
    console.warn("Could not remove old preview builds", error);
  });
  return state;
}

async function scheduleRestart(profile, request, current = profile) {
  for (const record of await daemons(current)) {
    const { activeThreads: count } = await readHealth(current, record);
    if (count === undefined)
      throw new Error(
        "This build cannot restart itself. Run pnpm run preview:desktop once from a terminal outside Spirit.",
      );
  }
  const id = path.basename(request.root);
  await writeRestart(profile, { id, status: "waiting", local: profile.local, ...request });
  try {
    await spawnHandoff(profile, fileURLToPath(import.meta.url), id, repoRoot);
  } catch (error) {
    clearRestart(profile);
    throw error;
  }
  return {
    ...(await previewStatus(profile)),
    message:
      "The build is ready. The restart begins when every thread is idle and has no background task running. End your turn now. You will get a message here after the restart.",
  };
}

async function start(profile) {
  // The daemon binds a Unix socket under data/task-owners on the first session.
  if (
    !profile.local &&
    Buffer.byteLength(path.join(profile.data, "task-owners", "0000000000000000.sock")) > 103
  ) {
    throw new Error("Preview data path is too long for macOS task sockets");
  }
  checkSharedRuntime(repoRoot);
  await generateBrandAssets();
  await seedPreview(profile, path.resolve(resolveSpiritDataDir()));
  const root = await createSnapshot(profile, repoRoot);

  const current = activeProfile(profile);
  const ancestors = ancestorPids();
  const inDaemon = (await daemons(current)).some(({ pid }) => ancestors.has(pid));
  const desktops = desktopProcesses(profile);
  const inDesktop = desktops.some(({ pid }) => ancestors.has(pid));
  const sameData = current.local === profile.local;
  const thread = inDaemon && sameData ? process.env.SPIRIT_THREAD_ID : undefined;
  // A newer build replaces a pending restart and takes over the threads that wait for it,
  // except when switching data stores where the previous thread IDs do not exist.
  const previousThreads = sameData ? (restartStatus(profile)?.threads ?? []) : [];
  const threads = [...new Set([...previousThreads, ...(thread ? [thread] : [])])];
  if (inDaemon || inDesktop) {
    return scheduleRestart(profile, { root, threads, desktop: desktops.length > 0 }, current);
  }
  clearRestart(profile);
  return replace(profile, { root, threads });
}

export async function handoff(profile, id) {
  const existing = readRestart(profile);
  const request = { ...existing, pid: process.pid };
  const target =
    existing?.local === undefined ? profile : { ...profile, local: Boolean(existing.local) };
  const isCurrent = () => {
    const current = readRestart(profile);
    return current?.id === id && current.status === "waiting";
  };
  await writeRestart(profile, request);
  process.send?.("ready");
  try {
    for (let done = false; !done;) {
      const idle = await waitForIdle({
        isCurrent,
        activeThreads: () => activeThreads(activeProfile(target), request),
      });
      if (!idle) {
        if (isCurrent()) clearRestart(profile);
        return;
      }
      done = await withPreviewLock(profile, 120_000, () =>
        finishRestart(target, request, isCurrent),
      );
    }
  } catch (error) {
    // Drop the threads. After a rollback, the previous build told them about the failure.
    const { root } = request;
    if (isCurrent())
      await writeRestart(profile, { id, root, status: "failed", error: String(error) });
    throw error;
  }
}

/** Returns false if a thread became busy while this process waited for the lock. */
async function finishRestart(profile, request, isCurrent) {
  if (!isCurrent()) return true;
  const active = await activeThreads(activeProfile(profile), request);
  if (active) return false;
  if (active === 0) await replace(profile, { ...request, unattended: true });
  clearRestart(profile);
  return true;
}

function withPreviewLock(profile, timeoutMs, work) {
  mkdirSync(profile.root, { recursive: true, mode: 0o700 });
  // Two launches of 90 seconds each fit into the stale limit.
  return withFileWriteLock(path.join(profile.root, "preview.lock"), work, {
    staleMs: 300_000,
    timeoutMs,
  });
}

export async function runPreview(action, profile, id) {
  if (process.platform !== "darwin") throw new Error("Desktop preview requires macOS");
  if (action === "status") return previewStatus(profile);
  if (action === "handoff") return handoff(profile, id);
  return withPreviewLock(profile, 1000, async () => {
    if (action === "start") return start(profile);
    if (action !== "stop") throw new Error(`Unknown preview action: ${action}`);
    clearRestart(profile);
    await stop(profile);
    return previewStatus(profile);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const branch = execFileSync("git", ["branch", "--show-current"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  const { action, id, daily } = parsePreviewArgs(process.argv.slice(2));
  const result = await runPreview(
    action,
    previewIdentity(repoRoot, branch, undefined, undefined, { daily }),
    id,
  );
  if (result) console.log(JSON.stringify(result));
}
