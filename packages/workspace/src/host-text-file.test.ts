import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  HostTextFileAccessDeniedError,
  readHostTextFile,
  statHostTextFile,
  writeHostTextFile,
} from "./host-text-file.js";

test("readHostTextFile reads and writes files inside an allowed workspace root", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "spirit-host-text-"));
  const filePath = path.join(dir, "sample.txt");
  await writeFile(filePath, "hello host file", "utf8");
  const access = { allowedRoots: [dir] };

  try {
    const stat = await statHostTextFile(filePath, access);
    assert.equal(stat.exists, true);
    assert.equal(stat.isFile, true);

    const read = await readHostTextFile(filePath, access);
    assert.equal(read.text, "hello host file");

    await writeHostTextFile(filePath, "updated host file", access);
    const reread = await readHostTextFile(filePath, access);
    assert.equal(reread.text, "updated host file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects reads, stats, and writes outside allowed roots and via symlink escape", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-host-confinement-"));
  const workspaceDir = path.join(root, "workspace");
  const outsideDir = path.join(root, "outside");
  const dataDir = path.join(root, "spirit-data");
  const homeDir = path.join(root, "home");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(path.join(dataDir, "server"), { recursive: true });
  await mkdir(path.join(dataDir, "plans"), { recursive: true });
  await mkdir(path.join(dataDir, "sessions", "s1", "tool-outputs"), { recursive: true });
  await mkdir(path.join(homeDir, ".ssh"), { recursive: true });

  const outsideFile = path.join(outsideDir, "secret.txt");
  const tokenFile = path.join(dataDir, "server", "server.token");
  const configFile = path.join(dataDir, "config.json");
  const trustFile = path.join(dataDir, "workspace-capability-trust.json");
  const sshKeyFile = path.join(homeDir, ".ssh", "id_ed25519");
  const planFile = path.join(dataDir, "plans", "plan.md");
  const toolOutputFile = path.join(dataDir, "sessions", "s1", "tool-outputs", "call.txt");
  const symlinkEscape = path.join(workspaceDir, "escape.txt");

  await writeFile(outsideFile, "outside secret", "utf8");
  await writeFile(tokenFile, "daemon-token", "utf8");
  await writeFile(configFile, "{}", "utf8");
  await writeFile(trustFile, "{}", "utf8");
  await writeFile(sshKeyFile, "PRIVATE KEY", "utf8");
  await writeFile(planFile, "# Plan", "utf8");
  await writeFile(toolOutputFile, "tool output", "utf8");
  await symlink(outsideFile, symlinkEscape);

  const access = { allowedRoots: [workspaceDir], spiritDataDir: dataDir, homeDir };

  try {
    // Out-of-workspace files and symlinks escaping the workspace are denied.
    for (const deniedPath of [
      outsideFile,
      path.join(outsideDir, "missing.txt"),
      symlinkEscape,
      tokenFile,
      configFile,
      trustFile,
      sshKeyFile,
    ]) {
      await assert.rejects(
        () => readHostTextFile(deniedPath, access),
        HostTextFileAccessDeniedError,
      );
      await assert.rejects(
        () => statHostTextFile(deniedPath, access),
        HostTextFileAccessDeniedError,
      );
      await assert.rejects(
        () => writeHostTextFile(deniedPath, "tampered", access),
        HostTextFileAccessDeniedError,
      );
    }

    // Even if homeDir itself is an allowed workspace root, ~/.ssh/* remains denied.
    await assert.rejects(
      () =>
        readHostTextFile(sshKeyFile, {
          allowedRoots: [homeDir],
          spiritDataDir: dataDir,
          homeDir,
        }),
      HostTextFileAccessDeniedError,
    );

    // Safe Spirit content subdirectories remain readable/writable as intended.
    assert.equal((await readHostTextFile(planFile, access)).text, "# Plan");
    await writeHostTextFile(planFile, "# Updated Plan", access);
    assert.equal((await readHostTextFile(planFile, access)).text, "# Updated Plan");

    // Session tool output archives are readable, but not writable via host file write.
    assert.equal((await readHostTextFile(toolOutputFile, access)).text, "tool output");
    await assert.rejects(
      () => writeHostTextFile(toolOutputFile, "tampered", access),
      HostTextFileAccessDeniedError,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
