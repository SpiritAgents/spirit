import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";

import { HOOK_MAX_STDERR_BYTES, HOOK_MAX_STDOUT_BYTES, runCommandHook } from "./command-runner.js";
import { buildHookEnvironment } from "./hook-env.js";

const SECRET_ENV_FIXTURES: Readonly<Record<string, string>> = {
  OPENAI_API_KEY: "sk-test-openai-secret",
  ANTHROPIC_API_KEY: "sk-ant-test-secret",
  GEMINI_API_KEY: "gm-test-secret",
  DEEPSEEK_API_KEY: "ds-test-secret",
  SPIRIT_SERVER_TOKEN: "spirit-srv-secret",
  SPIRIT_SERVER_SECRET: "spirit-srv-signing-secret",
  SPIRIT_API_TOKEN: "spirit-api-secret",
  AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
  AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  AWS_SESSION_TOKEN: "aws-session-secret",
  GITHUB_TOKEN: "ghp_secretTokenValue",
  GH_TOKEN: "gho_secretTokenValue",
  NPM_TOKEN: "npm_secretTokenValue",
  SSH_AUTH_SOCK: "/tmp/ssh-agent-secret.sock",
  DB_PASSWORD: "super-secret-db-password",
  DATABASE_URL: "postgres://user:secret@localhost/db",
  STRIPE_SECRET_KEY: "sk_live_secret",
  SLACK_BOT_TOKEN: "xoxb-secret",
};

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    return true;
  }
}

describe("hooks adversarial security suite", () => {
  test("sanitizes 18+ secret environment patterns across POSIX and Windows while preserving allowlisted vars", () => {
    const posixInput: NodeJS.ProcessEnv = {
      ...SECRET_ENV_FIXTURES,
      NODE_OPTIONS: "--require /tmp/evil-loader.cjs",
      PWD: "/host/daemon/cwd",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: "/home/alice",
      LC_ALL: "en_US.UTF-8",
      LC_TIME: "C",
      SPIRIT_HOOK_TRACE_ID: "trace-123",
      SPIRIT_HOOK_WORKSPACE: "/repo",
    };

    const posixSanitized = buildHookEnvironment(posixInput, "linux");
    for (const secretKey of Object.keys(SECRET_ENV_FIXTURES)) {
      assert.equal(
        secretKey in posixSanitized,
        false,
        `Expected secret var ${secretKey} to be stripped on POSIX`,
      );
    }
    assert.equal("NODE_OPTIONS" in posixSanitized, false);
    assert.equal("PWD" in posixSanitized, false);
    assert.equal(posixSanitized.PATH, "/usr/local/bin:/usr/bin:/bin");
    assert.equal(posixSanitized.HOME, "/home/alice");
    assert.equal(posixSanitized.LC_ALL, "en_US.UTF-8");
    assert.equal(posixSanitized.LC_TIME, "C");
    assert.equal(posixSanitized.SPIRIT_HOOK_TRACE_ID, "trace-123");
    assert.equal(posixSanitized.SPIRIT_HOOK_WORKSPACE, "/repo");

    const winInput: NodeJS.ProcessEnv = {
      ...SECRET_ENV_FIXTURES,
      openai_api_key: "lowercase-secret",
      Spirit_Server_Token: "mixed-case-secret",
      NODE_OPTIONS: "--require C:\\evil-loader.cjs",
      Node_Options: "--inspect=0.0.0.0:9229",
      PWD: "C:\\host\\daemon",
      Path: "C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      UserProfile: "C:\\Users\\alice",
      AppData: "C:\\Users\\alice\\AppData\\Roaming",
      LocalAppData: "C:\\Users\\alice\\AppData\\Local",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      lc_messages: "en_US.UTF-8",
      spirit_hook_mode: "audit",
    };

    const winSanitized = buildHookEnvironment(winInput, "win32");
    for (const secretKey of [
      ...Object.keys(SECRET_ENV_FIXTURES),
      "openai_api_key",
      "Spirit_Server_Token",
      "NODE_OPTIONS",
      "Node_Options",
      "PWD",
    ]) {
      assert.equal(
        secretKey in winSanitized,
        false,
        `Expected secret var ${secretKey} to be stripped on Windows`,
      );
    }
    assert.equal(winSanitized.Path, "C:\\Windows\\System32");
    assert.equal(winSanitized.SystemRoot, "C:\\Windows");
    assert.equal(winSanitized.ComSpec, "C:\\Windows\\System32\\cmd.exe");
    assert.equal(winSanitized.UserProfile, "C:\\Users\\alice");
    assert.equal(winSanitized.AppData, "C:\\Users\\alice\\AppData\\Roaming");
    assert.equal(winSanitized.LocalAppData, "C:\\Users\\alice\\AppData\\Local");
    assert.equal(winSanitized["ProgramFiles(x86)"], "C:\\Program Files (x86)");
    assert.equal(winSanitized.lc_messages, "en_US.UTF-8");
    assert.equal(winSanitized.spirit_hook_mode, "audit");
  });

  test.skipIf(process.platform === "win32")(
    "hook subprocess cannot exfiltrate host secret env vars while reading allowed vars",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-env-"));
      const trackedKeys = [
        ...Object.keys(SECRET_ENV_FIXTURES),
        "NODE_OPTIONS",
        "SPIRIT_HOOK_ADVERSARIAL_OK",
        "LC_COLLATE",
      ];
      const previousValues = new Map<string, string | undefined>();
      for (const key of trackedKeys) {
        previousValues.set(key, process.env[key]);
      }

      for (const [key, value] of Object.entries(SECRET_ENV_FIXTURES)) {
        process.env[key] = value;
      }
      process.env.NODE_OPTIONS = "--require /nonexistent-spirit-hook-loader.cjs";
      process.env.SPIRIT_HOOK_ADVERSARIAL_OK = "yes";
      process.env.LC_COLLATE = "C";

      try {
        const scriptPath = join(dir, "dump-env.mjs");
        await writeFile(
          scriptPath,
          `#!${process.execPath}
process.stdin.resume();
const keys = Object.keys(process.env);
process.stdout.write(JSON.stringify({
  permission: "allow",
  additionalContext: JSON.stringify({
    keys,
    hookVar: process.env.SPIRIT_HOOK_ADVERSARIAL_OK ?? null,
    lcVar: process.env.LC_COLLATE ?? null,
    hasPath: Boolean(process.env.PATH || process.env.Path),
  }),
}));
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const result = await runCommandHook({
          definition: {
            command: "dump-env.mjs",
            configDir: dir,
            scope: "user",
            timeout: 5,
          },
          inputJson: "{}",
        });

        assert.equal(result.record.failed, false);
        assert.equal(result.denied, false);
        const rawContext = result.effectiveOutput?.additionalContext;
        assert.ok(rawContext);
        const dumped = JSON.parse(rawContext) as {
          keys: string[];
          hookVar: string | null;
          lcVar: string | null;
          hasPath: boolean;
        };

        const leaked = [...Object.keys(SECRET_ENV_FIXTURES), "NODE_OPTIONS"].filter((key) =>
          dumped.keys.includes(key),
        );
        assert.deepEqual(leaked, []);
        assert.equal(dumped.hookVar, "yes");
        assert.equal(dumped.lcVar, "C");
        assert.equal(dumped.hasPath, true);
      } finally {
        for (const [key, prev] of previousValues.entries()) {
          if (prev === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = prev;
          }
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "rejects 3 MiB stdout flood for both failClosed true and false without parsing partial JSON",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-stdout-"));
      try {
        const scriptPath = join(dir, "flood-stdout.mjs");
        await writeFile(
          scriptPath,
          `#!${process.execPath}
process.stdin.resume();
// Emit a valid JSON object prefix followed by 3 MiB of padding to ensure truncated stdout is never trusted.
process.stdout.write('{"permission":"allow"}');
const chunk = Buffer.alloc(65536, " ");
for (let i = 0; i < 48; i += 1) {
  process.stdout.write(chunk);
}
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const failClosedResult = await runCommandHook({
          definition: {
            command: "flood-stdout.mjs",
            configDir: dir,
            scope: "user",
            timeout: 10,
            failClosed: true,
          },
          inputJson: "{}",
        });

        assert.equal(failClosedResult.denied, true);
        assert.equal(failClosedResult.record.failed, true);
        assert.equal(failClosedResult.record.stdout, null);
        assert.equal(failClosedResult.effectiveOutput?.permission, "deny");
        assert.equal(
          failClosedResult.effectiveOutput?.userMessage,
          "Hook stdout exceeded maximum allowed size.",
        );

        const failOpenResult = await runCommandHook({
          definition: {
            command: "flood-stdout.mjs",
            configDir: dir,
            scope: "user",
            timeout: 10,
            failClosed: false,
          },
          inputJson: "{}",
        });

        assert.equal(failOpenResult.denied, false);
        assert.equal(failOpenResult.record.failed, true);
        assert.equal(failOpenResult.record.stdout, null);
        assert.equal(failOpenResult.effectiveOutput, null);
        assert.ok(HOOK_MAX_STDOUT_BYTES === 1024 * 1024);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "bounds 4 MiB multi-byte UTF-8 stderr flood strictly within 1 MiB without broken surrogates",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-stderr-"));
      try {
        const scriptPath = join(dir, "flood-stderr-utf8.mjs");
        await writeFile(
          scriptPath,
          `#!${process.execPath}
process.stdin.resume();
// 3-byte CJK + 4-byte emoji = 7 UTF-8 bytes per unit; 9362 units = 65534 bytes per chunk; 64 chunks > 4 MiB.
const chunk = Buffer.from("中🚀".repeat(9362), "utf8");
for (let i = 0; i < 64; i += 1) {
  process.stderr.write(chunk);
}
process.stdout.write('{"permission":"allow"}');
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const result = await runCommandHook({
          definition: {
            command: "flood-stderr-utf8.mjs",
            configDir: dir,
            scope: "user",
            timeout: 10,
          },
          inputJson: "{}",
        });

        assert.equal(result.record.failed, false);
        assert.equal(result.effectiveOutput?.permission, "allow");

        const stderr = result.record.stderr ?? "";
        const byteLength = Buffer.byteLength(stderr, "utf8");
        assert.ok(
          byteLength <= HOOK_MAX_STDERR_BYTES,
          `Expected stderr <= ${String(HOOK_MAX_STDERR_BYTES)} bytes, got ${String(byteLength)}`,
        );
        assert.ok(stderr.endsWith("[hook stderr truncated]"));
        assert.equal(stderr.includes("\uFFFD"), false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "handles EPIPE safely when hook exits immediately without consuming large stdin",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-epipe-"));
      try {
        const exitZeroPath = join(dir, "immediate-zero.mjs");
        await writeFile(
          exitZeroPath,
          `#!${process.execPath}
process.exit(0);
`,
          "utf8",
        );
        await chmod(exitZeroPath, 0o755);

        const exitDenyPath = join(dir, "immediate-deny.mjs");
        await writeFile(
          exitDenyPath,
          `#!${process.execPath}
process.exit(2);
`,
          "utf8",
        );
        await chmod(exitDenyPath, 0o755);

        const bigInput = JSON.stringify({ blob: "z".repeat(1024 * 1024) });

        const zeroResult = await runCommandHook({
          definition: {
            command: "immediate-zero.mjs",
            configDir: dir,
            scope: "user",
            timeout: 5,
          },
          inputJson: bigInput,
        });
        assert.equal(zeroResult.record.exitCode, 0);
        assert.equal(zeroResult.record.failed, false);
        assert.equal(zeroResult.denied, false);

        const denyResult = await runCommandHook({
          definition: {
            command: "immediate-deny.mjs",
            configDir: dir,
            scope: "user",
            timeout: 5,
          },
          inputJson: bigInput,
        });
        assert.equal(denyResult.record.exitCode, 2);
        assert.equal(denyResult.denied, true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "terminates normal grandchild process in hook process group on timeout",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-pgid-normal-"));
      const pidFile = join(dir, "grandchild.pid");
      let grandchildPid: number | undefined;

      try {
        const scriptPath = join(dir, "spawn-grandchild.sh");
        await writeFile(
          scriptPath,
          `#!/bin/bash
sh -c 'printf "%s" "$$" > "$1.tmp" && mv "$1.tmp" "$1"; exec sleep 30' _ "${pidFile}" &
wait
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const result = await runCommandHook({
          definition: {
            command: "spawn-grandchild.sh",
            configDir: dir,
            scope: "user",
            timeout: 1.0,
            failClosed: true,
          },
          inputJson: "{}",
        });

        assert.equal(result.record.timedOut, true);
        assert.equal(result.record.failed, true);
        assert.equal(result.denied, true);

        const rawPid = (await readFile(pidFile, "utf8")).trim();
        grandchildPid = Number.parseInt(rawPid, 10);
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
        assert.equal(
          isProcessAlive(grandchildPid),
          false,
          `Expected normal grandchild PID ${String(grandchildPid)} to be dead after timeout`,
        );
      } finally {
        if (grandchildPid !== undefined) {
          try {
            process.kill(grandchildPid, "SIGKILL");
          } catch {
            // Already dead.
          }
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "escalates to SIGKILL and terminates SIGTERM-trapping grandchild on timeout",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-pgid-trap-"));
      const pidFile = join(dir, "trapped-grandchild.pid");
      let grandchildPid: number | undefined;

      try {
        const scriptPath = join(dir, "spawn-trapped-grandchild.sh");
        await writeFile(
          scriptPath,
          `#!/bin/bash
sh -c 'trap "" TERM; printf "%s" "$$" > "$1.tmp" && mv "$1.tmp" "$1"; exec sleep 30' _ "${pidFile}" &
wait
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const result = await runCommandHook({
          definition: {
            command: "spawn-trapped-grandchild.sh",
            configDir: dir,
            scope: "user",
            timeout: 1.0,
            failClosed: true,
          },
          inputJson: "{}",
        });

        assert.equal(result.record.timedOut, true);
        assert.equal(result.record.failed, true);
        assert.equal(result.denied, true);

        const rawPid = (await readFile(pidFile, "utf8")).trim();
        grandchildPid = Number.parseInt(rawPid, 10);
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
        assert.equal(
          isProcessAlive(grandchildPid),
          false,
          `Expected SIGTERM-trapping grandchild PID ${String(grandchildPid)} to be SIGKILLed after timeout`,
        );
      } finally {
        if (grandchildPid !== undefined) {
          try {
            process.kill(grandchildPid, "SIGKILL");
          } catch {
            // Already dead.
          }
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "terminates both SIGTERM-trapping hook and SIGTERM-trapping grandchild on timeout",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-sec-pgid-both-trap-"));
      const pidFile = join(dir, "both-trapped-grandchild.pid");
      let grandchildPid: number | undefined;

      try {
        const scriptPath = join(dir, "both-trapped.sh");
        await writeFile(
          scriptPath,
          `#!/bin/bash
trap '' TERM
sh -c 'trap "" TERM; printf "%s" "$$" > "$1.tmp" && mv "$1.tmp" "$1"; exec sleep 30' _ "${pidFile}" &
wait
`,
          "utf8",
        );
        await chmod(scriptPath, 0o755);

        const result = await runCommandHook({
          definition: {
            command: "both-trapped.sh",
            configDir: dir,
            scope: "user",
            timeout: 1.0,
            failClosed: false,
          },
          inputJson: "{}",
        });

        assert.equal(result.record.timedOut, true);
        assert.equal(result.record.failed, true);
        assert.equal(result.denied, false);

        const rawPid = (await readFile(pidFile, "utf8")).trim();
        grandchildPid = Number.parseInt(rawPid, 10);
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
        assert.equal(
          isProcessAlive(grandchildPid),
          false,
          `Expected trapped grandchild PID ${String(grandchildPid)} to be dead after timeout`,
        );
      } finally {
        if (grandchildPid !== undefined) {
          try {
            process.kill(grandchildPid, "SIGKILL");
          } catch {
            // Already dead.
          }
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
