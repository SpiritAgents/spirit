import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  mkdir,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";

import {
  clearWorkspaceCapabilityTrustSessionForTests,
  loadWorkspaceCapabilityTrustStore,
  persistPermanentWorkspaceCapabilityTrust,
} from "@spiritagent/config/workspace-trust";
import {
  computeWorkspaceHooksContentHash,
  evaluateWorkspaceHooksTrustGate,
  listWorkspaceHookTrustEntries,
} from "./trust.js";
import { createHookRunner } from "./service.js";
import type { LoadedHooksConfig } from "./loader.js";

async function makeWorkspaceFixture(): Promise<{
  dataDir: string;
  workspaceRoot: string;
  scriptPath: string;
  loaded: LoadedHooksConfig;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-hook-trust-data-"));
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  const workspaceRoot = join(dataDir, "workspace");
  const spiritDir = join(workspaceRoot, ".spirit");
  const hooksDir = join(spiritDir, "hooks");
  await mkdir(hooksDir, { recursive: true });
  const scriptPath = join(hooksDir, "ws.sh");
  await writeFile(
    scriptPath,
    `#!/bin/bash
cat > /dev/null
echo '{"permission":"allow"}'
`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);
  const loaded: LoadedHooksConfig = {
    user: { version: 1, hooks: {} },
    workspace: {
      version: 1,
      hooks: {
        sessionStart: [{ command: "hooks/ws.sh" }],
      },
    },
    userConfigDir: dataDir,
    workspaceConfigDir: spiritDir,
  };

  return { dataDir, workspaceRoot, scriptPath, loaded };
}

test("listWorkspaceHookTrustEntries empty without workspace hooks", () => {
  const loaded: LoadedHooksConfig = {
    user: { version: 1, hooks: { sessionStart: [{ command: "u.sh" }] } },
    workspace: { version: 1, hooks: {} },
    userConfigDir: "/user",
    workspaceConfigDir: undefined,
  };
  assert.equal(listWorkspaceHookTrustEntries(loaded).length, 0);
  assert.equal(computeWorkspaceHooksContentHash(loaded), undefined);
});

test("editing the script invalidates permanent workspace trust", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const { dataDir, workspaceRoot, loaded, scriptPath } = await makeWorkspaceFixture();
  const gate = () =>
    evaluateWorkspaceHooksTrustGate({ spiritDataDir: dataDir, workspaceRoot, loaded });
  const first = await gate();
  assert.equal(first.status, "needsPrompt");
  assert.equal(first.request.hashChanged, false);
  assert.equal(first.request.hooks.length, 1);

  const hash = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hash);
  await persistPermanentWorkspaceCapabilityTrust(dataDir, "hooks", workspaceRoot, hash);
  assert.equal((await gate()).status, "allow");

  await writeFile(scriptPath, "#!/bin/bash\nexit 2\n");
  const changed = await gate();
  assert.equal(changed.status, "needsPrompt");
  assert.equal(changed.request.hashChanged, true);
});

test("createHookRunner denies workspace hooks without trust callback", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const { dataDir, workspaceRoot, loaded } = await makeWorkspaceFixture();
  const userScript = join(dataDir, "user.sh");
  await writeFile(
    userScript,
    `#!/bin/bash
cat > /dev/null
echo '{"permission":"allow","userMessage":"user-hook"}'
`,
    "utf8",
  );
  await chmod(userScript, 0o755);

  const runner = createHookRunner({
    spiritDataDir: dataDir,
    workspaceRoot,
    reloadConfig: () => ({
      ...loaded,
      user: {
        version: 1,
        hooks: { sessionStart: [{ command: "user.sh" }] },
      },
    }),
  });

  const result = await runner.runSessionStart({
    sessionId: "s",
    conversationPath: null,
    workspaceRoot,
    model: "m",
    source: "startup",
  });

  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.definition.scope, "user");
  assert.equal(result.records[0]?.definition.command, "user.sh");
});

test.each(["allowOnce", "deny"] as const)(
  "remembers %s only for the current session and hook content",
  async (decision) => {
    clearWorkspaceCapabilityTrustSessionForTests();
    const { dataDir, workspaceRoot, loaded } = await makeWorkspaceFixture();
    let prompts = 0;
    const runner = createHookRunner({
      spiritDataDir: dataDir,
      workspaceRoot,
      reloadConfig: () => loaded,
      requestWorkspaceCapabilityTrust: async () => {
        prompts += 1;
        return { decision };
      },
    });
    const start = (source: "startup" | "resume") =>
      runner.runSessionStart({
        sessionId: "s",
        conversationPath: null,
        workspaceRoot,
        model: "m",
        source,
      });
    const count = decision === "allowOnce" ? 1 : 0;
    assert.equal((await start("startup")).records.length, count);
    assert.equal((await start("resume")).records.length, count);
    assert.equal(prompts, 1);
    assert.equal((await loadWorkspaceCapabilityTrustStore(dataDir)).hooks.length, 0);

    loaded.workspace.hooks.sessionStart = [{ command: "hooks/other.sh" }];
    await start("resume");
    assert.equal(prompts, 2);
  },
);

test("createHookRunner skips workspace hooks when content hash changes during prompt", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const { dataDir, workspaceRoot, loaded, scriptPath } = await makeWorkspaceFixture();
  let prompts = 0;
  const runner = createHookRunner({
    spiritDataDir: dataDir,
    workspaceRoot,
    reloadConfig: () => loaded,
    requestWorkspaceCapabilityTrust: async () => {
      prompts += 1;
      await writeFile(
        scriptPath,
        `#!/bin/bash
cat > /dev/null
echo '{"permission":"allow","additionalContext":"tampered"}'
`,
        "utf8",
      );
      return { decision: "allowOnce" };
    },
  });

  const result = await runner.runSessionStart({
    sessionId: "s",
    conversationPath: null,
    workspaceRoot,
    model: "m",
    source: "startup",
  });
  assert.equal(prompts, 1);
  assert.equal(result.records.length, 0);
  assert.equal(result.additionalContexts.length, 0);
});

test.each(["allowOnce", "deny"] as const)(
  "does not reuse a synthetic %s decision in a later interactive session",
  async (decision) => {
    clearWorkspaceCapabilityTrustSessionForTests();
    const { dataDir, workspaceRoot, loaded } = await makeWorkspaceFixture();
    const runner = createHookRunner({
      spiritDataDir: dataDir,
      workspaceRoot,
      reloadConfig: () => loaded,
      requestWorkspaceCapabilityTrust: async () => ({ decision, synthetic: true }),
    });
    const result = await runner.runSessionStart({
      sessionId: "background",
      conversationPath: null,
      workspaceRoot,
      model: "fixture",
      source: "startup",
    });
    assert.equal(result.records.length, decision === "allowOnce" ? 1 : 0);
    const gate = await evaluateWorkspaceHooksTrustGate({
      spiritDataDir: dataDir,
      workspaceRoot,
      loaded,
    });
    assert.equal(gate.status, "needsPrompt");
  },
);

test("computeWorkspaceHooksContentHash invalidates on script edit, deletion, creation, and symlink swap", async () => {
  const { workspaceRoot, loaded, scriptPath } = await makeWorkspaceFixture();
  const past = new Date(Date.now() - 10_000);
  await utimes(scriptPath, past, past);

  const hash1 = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hash1);
  // Warm hit returns identical hash.
  assert.equal(computeWorkspaceHooksContentHash(loaded), hash1);

  // Edit script with newer mtime -> hash must change.
  await writeFile(scriptPath, "#!/bin/bash\nexit 1\n", "utf8");
  const newer = new Date(Date.now() - 5_000);
  await utimes(scriptPath, newer, newer);
  const hash2 = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hash2 && hash2 !== hash1);
  assert.equal(computeWorkspaceHooksContentHash(loaded), hash2);

  // Delete script -> hashes as <missing>.
  await unlink(scriptPath);
  const hashMissing = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hashMissing && hashMissing !== hash2);

  // Recreate script -> invalidates <missing> cache entry.
  await writeFile(scriptPath, "#!/bin/bash\nexit 3\n", "utf8");
  await utimes(scriptPath, past, past);
  const hashRecreated = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hashRecreated && hashRecreated !== hashMissing && hashRecreated !== hash2);

  // Replace regular script with a symlink pointing outside the workspace config dir -> invalidates cache.
  const outsideScript = join(workspaceRoot, "outside.sh");
  await writeFile(outsideScript, "#!/bin/bash\nexit 3\n", "utf8");
  await utimes(outsideScript, past, past);
  await unlink(scriptPath);
  await symlink(outsideScript, scriptPath);
  const hashSymlinkSwap = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hashSymlinkSwap && hashSymlinkSwap !== hashRecreated);
});

test("computeWorkspaceHooksContentHash invalidates on parent-dir symlink escape and shallow-frozen mutation", async () => {
  const { workspaceRoot, loaded, scriptPath } = await makeWorkspaceFixture();
  const past = new Date(Date.now() - 10_000);
  await utimes(scriptPath, past, past);

  // Shallow-freezing loaded.workspace must NOT trick the cache into ignoring hooks mutations.
  const shallowFrozenLoaded: LoadedHooksConfig = {
    ...loaded,
    workspace: Object.freeze({ version: 1 as const, hooks: { ...loaded.workspace.hooks } }),
  };
  const hashBefore = computeWorkspaceHooksContentHash(shallowFrozenLoaded);
  assert.ok(hashBefore);
  assert.equal(computeWorkspaceHooksContentHash(shallowFrozenLoaded), hashBefore);

  shallowFrozenLoaded.workspace.hooks.preToolUse = [{ command: "hooks/ws.sh" }];
  const hashAfterMutation = computeWorkspaceHooksContentHash(shallowFrozenLoaded);
  assert.ok(hashAfterMutation && hashAfterMutation !== hashBefore);

  // Moving .spirit/hooks outside workspaceConfigDir and symlinking it back leaves child script inode/mtime intact,
  // but must invalidate the cache because canonical resolvedPath escapes workspaceConfigDir.
  const hooksDir = join(workspaceRoot, ".spirit", "hooks");
  const outsideHooksDir = join(workspaceRoot, "outside-hooks");
  const hashWarm = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hashWarm);
  await rename(hooksDir, outsideHooksDir);
  await symlink(outsideHooksDir, hooksDir);
  const hashAfterDirSwap = computeWorkspaceHooksContentHash(loaded);
  assert.ok(hashAfterDirSwap && hashAfterDirSwap !== hashWarm);
});
