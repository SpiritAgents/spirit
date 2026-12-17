import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, onTestFinished, test, vi } from "vitest";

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

test("hook children inherit platform-specific essentials but no host secrets", () => {
  const common = {
    ...SECRET_ENV_FIXTURES,
    NODE_OPTIONS: "--require /tmp/evil-loader.cjs",
    PWD: "/host/daemon",
    SPIRIT_API_KEY: "secret",
    CUSTOM_SECRET: "secret",
    SPIRIT_HOOK_: "bare",
    LC_: "bare",
    LC_EMPTY: undefined,
  };
  const posix = {
    PATH: "/usr/bin",
    HOME: "/home/dev",
    XDG_STATE_HOME: "/home/dev/.local/state",
    LC_ALL: "C",
    SPIRIT_HOOK_MODE: "strict",
  };
  assert.deepEqual(
    buildHookEnvironment(
      {
        ...common,
        ...posix,
        path: "/malicious/bin",
        lc_all: "C",
        spirit_hook_mode: "lowercase",
        SystemRoot: "C:\\Windows",
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      },
      "linux",
    ),
    posix,
  );

  const windows = {
    Path: "C:\\Windows\\System32",
    SystemRoot: "C:\\Windows",
    ComSpec: "C:\\Windows\\System32\\cmd.exe",
    UserProfile: "C:\\Users\\dev",
    AppData: "C:\\Users\\dev\\AppData\\Roaming",
    LocalAppData: "C:\\Users\\dev\\AppData\\Local",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    "CommonProgramFiles(x86)": "C:\\Program Files (x86)\\Common Files",
    lc_ctype: "en_US.UTF-8",
    spirit_hook_flag: "1",
  };
  assert.deepEqual(
    buildHookEnvironment(
      {
        ...common,
        ...windows,
        Spirit_Server_Token: "secret",
        Provider_Api_Key: "secret-key",
        Node_Options: "--require C:\\evil.cjs",
        Pwd: "C:\\host-daemon",
      },
      "win32",
    ),
    windows,
  );
});

async function hookDir() {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeHook(dir: string, script: string) {
  const command = "run";
  const scriptPath = join(dir, command);
  await writeFile(scriptPath, script);
  await chmod(scriptPath, 0o755);
  return { command, configDir: dir, scope: "user" as const, timeout: 5 };
}

test("failClosed blocks missing scripts and paths outside the config directory", async () => {
  const configDir = await hookDir();
  const run = (command: string) =>
    runCommandHook({
      definition: { command, configDir, scope: "user", timeout: 5, failClosed: true },
      inputJson: "{}",
    });
  const missing = await run("missing.sh");
  assert.equal(missing.denied, true);
  assert.equal(missing.record.failed, true);
  const escaped = await run("../outside.sh");
  assert.equal(escaped.denied, true);
  assert.match(escaped.record.stderr ?? "", /config directory/i);
});

describe.skipIf(process.platform === "win32")("hook process isolation", () => {
  test("failClosed blocks invalid stdout JSON", async () => {
    const definition = await writeHook(
      await hookDir(),
      "#!/bin/bash\ncat >/dev/null\necho not-json\n",
    );
    const result = await runCommandHook({
      definition: { ...definition, failClosed: true },
      inputJson: "{}",
    });
    assert.equal(result.denied, true);
    assert.equal(result.effectiveOutput?.permission, "deny");
  });

  test("zero timeout uses the default duration and allows the hook to request confirmation", async () => {
    const definition = await writeHook(
      await hookDir(),
      `#!/bin/bash
cat >/dev/null
sleep 0.05
echo '{"permission":"ask","userMessage":"please confirm"}'
`,
    );
    const result = await runCommandHook({
      definition: { ...definition, timeout: 0 },
      inputJson: "{}",
    });
    assert.equal(result.record.timedOut, false);
    assert.equal(result.denied, false);
    assert.equal(result.effectiveOutput?.permission, "ask");
    assert.equal(result.effectiveOutput?.userMessage, "please confirm");
  });

  test("hook subprocess cannot exfiltrate host secret environment variables", async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    for (const [key, value] of Object.entries(SECRET_ENV_FIXTURES)) {
      vi.stubEnv(key, value);
    }
    vi.stubEnv("NODE_OPTIONS", "--require /nonexistent-spirit-hook-loader.cjs");
    vi.stubEnv("SPIRIT_HOOK_TEST", "yes");
    vi.stubEnv("LC_COLLATE", "C");

    const definition = await writeHook(
      await hookDir(),
      `#!${process.execPath}
process.stdin.resume();
process.stdout.write(JSON.stringify({
  permission: "allow",
  additionalContext: JSON.stringify({
    keys: Object.keys(process.env),
    hookVar: process.env.SPIRIT_HOOK_TEST,
    lcVar: process.env.LC_COLLATE,
    hasPath: Boolean(process.env.PATH || process.env.Path),
  }),
}));
`,
    );
    const result = await runCommandHook({ definition, inputJson: "{}" });
    assert.equal(result.record.failed, false);
    const rawContext = result.effectiveOutput?.additionalContext;
    assert.ok(rawContext);
    const dumped = JSON.parse(rawContext);
    const leaked = [...Object.keys(SECRET_ENV_FIXTURES), "NODE_OPTIONS"].filter((key) =>
      dumped.keys.includes(key),
    );
    assert.deepEqual(leaked, []);
    assert.equal(dumped.hookVar, "yes");
    assert.equal(dumped.lcVar, "C");
    assert.equal(dumped.hasPath, true);
  });

  test("oversized stdout never authorizes a hook from a partial JSON result", async () => {
    const definition = await writeHook(
      await hookDir(),
      `#!${process.execPath}
process.stdin.resume();
process.stdout.write('{"permission":"allow"}');
process.stdout.write(Buffer.alloc(${HOOK_MAX_STDOUT_BYTES * 3}, " "));
`,
    );
    for (const failClosed of [true, false]) {
      const result = await runCommandHook({
        definition: { ...definition, failClosed },
        inputJson: "{}",
      });
      assert.equal(result.record.failed, true);
      assert.equal(result.record.stdout, null);
      assert.equal(result.denied, failClosed);
      if (failClosed) assert.equal(result.effectiveOutput?.permission, "deny");
      else assert.equal(result.effectiveOutput, null);
    }
  });

  test("truncates multibyte stderr at a UTF-8 boundary within the byte budget", async () => {
    const definition = await writeHook(
      await hookDir(),
      `#!${process.execPath}
process.stdin.resume();
process.stderr.write("中🚀".repeat(${Math.ceil(HOOK_MAX_STDERR_BYTES / 7) * 4}));
process.stdout.write('{"permission":"allow"}');
`,
    );
    const result = await runCommandHook({ definition, inputJson: "{}" });
    assert.equal(result.record.failed, false);
    assert.equal(result.effectiveOutput?.permission, "allow");
    const stderr = result.record.stderr ?? "";
    assert.ok(Buffer.byteLength(stderr, "utf8") <= HOOK_MAX_STDERR_BYTES);
    assert.ok(stderr.endsWith("[hook stderr truncated]"));
    assert.equal(stderr.includes("\uFFFD"), false);
  });

  test("an early exit preserves the hook decision even when writing stdin raises EPIPE", async () => {
    const inputJson = JSON.stringify({ blob: "z".repeat(1024 * 1024) });
    for (const exitCode of [0, 2]) {
      const definition = await writeHook(await hookDir(), `#!/bin/bash\nexit ${exitCode}\n`);
      const result = await runCommandHook({ definition, inputJson });
      assert.equal(result.record.exitCode, exitCode);
      assert.equal(result.denied, exitCode === 2);
      if (exitCode === 0) assert.equal(result.record.failed, false);
    }
  });

  test.concurrent.for([
    { parentIgnoresTerm: false, childIgnoresTerm: false, failClosed: true },
    { parentIgnoresTerm: false, childIgnoresTerm: true, failClosed: true },
    { parentIgnoresTerm: true, childIgnoresTerm: true, failClosed: false },
  ])(
    "timeout stops the process group (parentIgnoresTerm=$parentIgnoresTerm, childIgnoresTerm=$childIgnoresTerm)",
    async ({ parentIgnoresTerm, childIgnoresTerm, failClosed }, { onTestFinished }) => {
      const dir = await mkdtemp(join(tmpdir(), "spirit-hook-timeout-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const pidFile = join(dir, "grandchild.pid");
      const definition = await writeHook(
        dir,
        `#!/bin/bash
${parentIgnoresTerm ? "trap '' TERM" : ""}
sh -c '${childIgnoresTerm ? 'trap "" TERM;' : ""} printf "%s" "$$" > "$1.tmp" && mv "$1.tmp" "$1"; exec sleep 30' _ "${pidFile}" &
wait
`,
      );
      const result = await runCommandHook({
        definition: { ...definition, timeout: 1, failClosed },
        inputJson: "{}",
      });

      const pid = Number.parseInt(await readFile(pidFile, "utf8"), 10);
      assert.ok(Number.isInteger(pid) && pid > 0);
      if (isProcessAlive(pid)) {
        process.kill(pid, "SIGKILL");
        assert.fail(`Hook left grandchild ${pid} alive`);
      }
      assert.equal(result.record.timedOut, true);
      assert.equal(result.record.failed, true);
      assert.equal(result.denied, failClosed);
    },
  );
});
