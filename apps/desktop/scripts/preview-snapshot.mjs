/** Copy a finished build out of the checkout so later builds cannot replace the files of a running preview. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, readlink, rename, rm, symlink } from "node:fs/promises";
import path from "node:path";

const buildId = /^\d{17}$/;

export const buildsDir = (profile) => path.join(profile.root, "builds");
const modulesDir = (profile) => path.join(profile.root, "modules");

export function isSnapshot(profile, root) {
  return path.dirname(root) === buildsDir(profile) && buildId.test(path.basename(root));
}

// APFS clones share storage with the original. Other volumes get a normal copy.
// Workspace links are relative and must keep pointing inside the snapshot.
function clone(source, target, filter) {
  return cp(source, target, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    ...(filter ? { filter } : {}),
  });
}

async function publish(target, write) {
  const partial = `${target}.partial`;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true });
  await write(partial);
  await rename(partial, target);
}

export async function createSnapshot(profile, checkout, now = new Date()) {
  // Third-party packages change only with the installed lockfile, so builds share one copy.
  const lock = readFileSync(path.join(checkout, "node_modules/.pnpm/lock.yaml"));
  const modules = path.join(
    modulesDir(profile),
    createHash("sha256").update(lock).digest("hex").slice(0, 16),
  );
  if (!existsSync(modules)) {
    // Hoisted packages resolve each other through a parent directory with this exact name.
    await publish(modules, (dir) =>
      clone(path.join(checkout, "node_modules"), path.join(dir, "node_modules")),
    );
  }

  const root = path.join(buildsDir(profile), now.toISOString().replace(/\D/g, ""));
  await publish(root, async (dir) => {
    const workspaces = [
      "apps/desktop",
      "apps/web",
      "extensions/providers/chatgpt",
      ...readdirSync(path.join(checkout, "packages")).map((name) => `packages/${name}`),
    ].filter((name) => existsSync(path.join(checkout, name, "package.json")));
    await Promise.all(
      workspaces.map((name) => {
        const source = path.join(checkout, name);
        return clone(source, path.join(dir, name), (file) => {
          // Skip caches and the signed Electron bundle, which stays shared.
          const [top] = path.relative(source, file).split(path.sep);
          return !top.startsWith(".") && !/\.(map|d\.ts)$/.test(file);
        });
      }),
    );
    await symlink(
      path.join(path.relative(root, modules), "node_modules"),
      path.join(dir, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
  });
  return root;
}

/** Keep the listed builds and any build that a process still uses. */
export async function pruneSnapshots(profile, keep) {
  const { stdout, status } = spawnSync("/bin/ps", ["-axww", "-o", "command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (status !== 0) return;
  const usedModules = new Set();
  for (const name of readdirSync(buildsDir(profile))) {
    const root = path.join(buildsDir(profile), name);
    if (keep.includes(root) || stdout.includes(`${root}/`)) {
      const target = await readlink(path.join(root, "node_modules"));
      usedModules.add(path.dirname(path.resolve(root, target)));
    } else {
      await rm(root, { recursive: true, force: true });
    }
  }
  for (const name of readdirSync(modulesDir(profile))) {
    const modules = path.join(modulesDir(profile), name);
    if (!usedModules.has(modules)) await rm(modules, { recursive: true, force: true });
  }
}
