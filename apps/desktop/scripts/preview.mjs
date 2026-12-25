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

const require = createRequire(import.meta.url);
const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = realpathSync(path.resolve(desktopRoot, "../.."));
const entry = path.join(desktopRoot, "dist-electron/electron/main.js");
const serverEntry = path.join(repoRoot, "packages/server/dist/src/entry.js");
const previewServer = path.join(desktopRoot, "scripts/preview-server.mjs");

// Git lists the main worktree first, even when it has a feature branch checked out.
const mainWorktree = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
  cwd: repoRoot,
  encoding: "utf8",
})
  .split("\0", 1)[0]
  .slice("worktree ".length);
const bundleDir = devElectronDir(path.join(mainWorktree, "apps/desktop"));
const sharedExecutable = brandedMacExecutable(bundleDir);

function checkSharedRuntime() {
  const app = brandedAppPath(bundleDir);
  if (!existsSync(app)) {
    throw new Error(`Prepare the signed development bundle in the main worktree first: ${app}`);
  }
  accessSync(sharedExecutable, constants.X_OK);
  accessSync(entry, constants.R_OK);
  accessSync(serverEntry, constants.R_OK);
  accessSync(path.join(repoRoot, "apps/web/dist/index.html"), constants.R_OK);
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

export function previewIdentity(checkout, branch, home = homedir(), primary = mainWorktree) {
  const canonical = realpathSync(checkout);
  const local = canonical === realpathSync(primary);
  const id = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  const label = branch
    .split("/")
    .at(-1)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/(^| )\p{L}/gu, (word) => word.toUpperCase())
    .slice(0, 52);
  const name = local ? product.name : `${product.name} ${label || "Preview"} ${id.slice(0, 5)}`;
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
    secondaryLanguageModel: config?.secondaryLanguageModel,
    imageGenerationModel: config?.imageGenerationModel,
    videoGenerationModel: config?.videoGenerationModel,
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

export function matchesCommand(command, profile, kind) {
  // Older previews ran the server entry directly. Both still require authenticated ownership.
  if (kind === "daemon" && command === `${sharedExecutable} ${previewServer} serve`) return true;
  const args =
    kind === "desktop" ? `${entry} --spirit-preview=${profile.root}` : `${serverEntry} serve`;
  return command === `${sharedExecutable} ${args}`;
}

// A normal daemon in the main worktree can have exactly the same command.
// Verify the private registry entry over the preview's authenticated socket.
async function ownsDaemon(profile, { pid, instanceId, host, port }) {
  if (!matchesCommand(commandFor(pid), profile, "daemon")) return false;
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

export async function previewStatus(profile, polling = false) {
  const desktop = readJson(path.join(profile.root, "desktop.json"));
  const running = desktop && matchesCommand(commandFor(desktop.pid), profile, "desktop");
  const renderer = running && commandFor(desktop.rendererPid).includes("--type=renderer");
  if (polling && !renderer) return;
  let daemonPid;
  for (const record of profile.local ? [] : await listInstances(profile.data, { prune: false })) {
    if (await ownsDaemon(profile, record)) {
      daemonPid = record.pid;
      break;
    }
  }
  return {
    name: running ? desktop.name : profile.name,
    id: profile.id,
    // The primary checkout publishes its renderer after bootstrap with the shared server.
    status: renderer && (profile.local || daemonPid) ? "ready" : running ? "starting" : "stopped",
    pid: running ? desktop.pid : undefined,
    rendererPid: running ? desktop.rendererPid : undefined,
    daemonPid,
  };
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

export async function stop(profile) {
  const desktop = readJson(path.join(profile.root, "desktop.json"));
  if (desktop) {
    const wasIsolated = !profile.local || !desktop.local;
    // Fail before closing the window if a matching daemon cannot be authenticated.
    if (wasIsolated) {
      for (const record of await listInstances(profile.data)) await ownsDaemon(profile, record);
    }
    if (matchesCommand(commandFor(desktop.pid), profile, "desktop")) {
      process.kill(desktop.pid, "SIGTERM");
      await waitFor(() => !isProcessAlive(desktop.pid), "Preview Desktop did not quit");
    }
  }
  // A legacy primary preview may still have a *private* daemon. Never inspect
  // or signal the shared daemon used by the daily Desktop and CLI.
  if (profile.local && (!desktop || desktop.local)) return;
  // Check again after Desktop exits, including any daemon registered during shutdown.
  for (const record of await listInstances(profile.data)) {
    if (!(await ownsDaemon(profile, record))) continue;
    const { pid } = record;
    process.kill(pid, "SIGTERM");
    await waitFor(() => !isProcessAlive(pid), "Preview daemon did not quit");
  }
}

export async function preparePreviewRestart(profile, serverDataDir, timeoutMs = 5_000) {
  if (!profile.local) return stop(profile);

  // A new connection (even server.health) cancels the shared daemon's idle exit.
  // Observe the original registrations passively, ignoring any replacement.
  const registrations = () => listInstances(serverDataDir, { prune: false });
  const previous = new Set((await registrations()).map(({ instanceId }) => instanceId));
  await stop(profile);
  if (!previous.size) return;

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = (await registrations()).filter(
      ({ instanceId, pid }) => previous.has(instanceId) && isProcessAlive(pid),
    );
    if (!remaining.length) return;
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) {
      // Other clients and background tasks are entitled to keep the server alive.
      console.warn(
        `Shared Spirit server still running (PID ${remaining.map(({ pid }) => pid).join(", ")}). Desktop may reuse the previous backend build.`,
      );
      return;
    }
    await delay(Math.min(timeLeft, 100));
  }
}

async function start(profile) {
  // The daemon binds a Unix socket under data/task-owners on the first session.
  if (
    !profile.local &&
    Buffer.byteLength(path.join(profile.data, "task-owners", "0000000000000000.sock")) > 103
  ) {
    throw new Error("Preview data path is too long for macOS task sockets");
  }
  const destApp = checkSharedRuntime();
  await generateBrandAssets();
  const source = path.resolve(resolveSpiritDataDir());
  await seedPreview(profile, source);
  const providers = profile.local
    ? []
    : (readJson(path.join(profile.root, "providers.json")) ?? []);
  await preparePreviewRestart(profile, process.env.SPIRIT_SERVER_DATA_DIR?.trim() || source);
  execFileSync("/usr/bin/open", [
    "-ng",
    destApp,
    "--stderr",
    path.join(profile.root, "desktop.log"),
    "--env",
    "VITE_DEV_SERVER_URL=",
    "--env",
    `PATH=${process.env.PATH}`,
    "--env",
    `SPIRIT_PREVIEW_WORKSPACE_ROOT=${repoRoot}`,
    "--env",
    `SPIRIT_PREVIEW_NAME=${profile.name}`,
    "--env",
    `SPIRIT_PREVIEW_PROVIDERS=${JSON.stringify(providers)}`,
    "--env",
    `SPIRIT_PREVIEW_SOURCE=${source}`,
    "--env",
    `SPIRIT_PREVIEW_PRIMARY=${realpathSync(mainWorktree)}`,
    "--args",
    entry,
    `--spirit-preview=${profile.root}`,
  ]);
  return waitFor(
    async () => {
      const state = await previewStatus(profile, true);
      return state?.status === "ready" && state;
    },
    `Preview is still starting. Check for a Keychain prompt and run pnpm run preview:desktop:status. Logs: ${profile.root}/desktop.log`,
    90000,
  );
}

export async function runPreview(action, profile) {
  if (process.platform !== "darwin") throw new Error("Desktop preview requires macOS");
  if (action === "status") return previewStatus(profile);
  mkdirSync(profile.root, { recursive: true, mode: 0o700 });
  return withFileWriteLock(
    path.join(profile.root, "preview.lock"),
    async () => {
      if (action === "start") return start(profile);
      if (action === "stop") await stop(profile);
      else throw new Error(`Unknown preview action: ${action}`);
      return previewStatus(profile);
    },
    { staleMs: 120000, timeoutMs: 1000 },
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const branch = execFileSync("git", ["branch", "--show-current"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  console.log(JSON.stringify(await runPreview(process.argv[2], previewIdentity(repoRoot, branch))));
}
