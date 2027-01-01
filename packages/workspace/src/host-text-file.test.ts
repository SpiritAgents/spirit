import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  HostTextFileAccessDeniedError,
  readHostTextFile,
  resolveHostTextFilePath,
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

test("a shared path prefix does not grant access or mask an allowed symlink root", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "spirit-host-roots-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const sibling = path.join(root, "project-extra");
  const alias = path.join(root, "alias");
  const file = path.join(sibling, "notes.txt");
  await mkdir(project);
  await mkdir(sibling);
  await writeFile(file, "notes");
  await symlink(sibling, alias, "junction");

  await assert.rejects(
    readHostTextFile(file, { allowedRoots: [project] }),
    HostTextFileAccessDeniedError,
  );
  const read = await readHostTextFile(file, { allowedRoots: [project, alias] });
  assert.equal(read.text, "notes");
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
  await mkdir(path.join(dataDir, "rules"), { recursive: true });
  await mkdir(path.join(dataDir, "sessions", "s1", "tool-outputs"), { recursive: true });
  await mkdir(path.join(homeDir, ".ssh"), { recursive: true });

  const outsideFile = path.join(outsideDir, "secret.txt");
  const tokenFile = path.join(dataDir, "server", "server.token");
  const configFile = path.join(dataDir, "config.json");
  const trustFile = path.join(dataDir, "workspace-capability-trust.json");
  const sshKeyFile = path.join(homeDir, ".ssh", "id_ed25519");
  const ruleFile = path.join(dataDir, "rules", "rule.md");
  const toolOutputFile = path.join(dataDir, "sessions", "s1", "tool-outputs", "call.txt");
  const symlinkEscape = path.join(workspaceDir, "escape.txt");

  await writeFile(outsideFile, "outside secret", "utf8");
  await writeFile(tokenFile, "daemon-token", "utf8");
  await writeFile(configFile, "{}", "utf8");
  await writeFile(trustFile, "{}", "utf8");
  await writeFile(sshKeyFile, "PRIVATE KEY", "utf8");
  await writeFile(ruleFile, "# Rule", "utf8");
  await writeFile(toolOutputFile, "tool output", "utf8");
  await symlink(outsideFile, symlinkEscape);

  const access = { allowedRoots: [workspaceDir], spiritDataDir: dataDir, homeDir };

  try {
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

    assert.equal((await readHostTextFile(ruleFile, access)).text, "# Rule");
    await writeHostTextFile(ruleFile, "# Updated Rule", access);
    assert.equal((await readHostTextFile(ruleFile, access)).text, "# Updated Rule");

    // Session tool output archives are readable, but not writable via host file write.
    assert.equal((await readHostTextFile(toolOutputFile, access)).text, "tool output");
    await assert.rejects(
      () => writeHostTextFile(toolOutputFile, "tampered", access),
      HostTextFileAccessDeniedError,
    );

    // Missing files inside an allowed root fail with ENOENT from resolveHostTextFilePath.
    await assert.rejects(
      () => resolveHostTextFilePath(path.join(workspaceDir, "does-not-exist.txt"), access, "read"),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        (error as NodeJS.ErrnoException).code === "ENOENT",
    );

    // Newly created symlink escapes inside an allowed root are still denied.
    const lateSymlink = path.join(workspaceDir, "late-escape.txt");
    await symlink(outsideFile, lateSymlink);
    await assert.rejects(
      () => readHostTextFile(lateSymlink, access),
      HostTextFileAccessDeniedError,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
