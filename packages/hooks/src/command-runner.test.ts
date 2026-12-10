import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { test } from "vitest";

import {
  HOOK_MAX_STDERR_BYTES,
  HOOK_MAX_STDOUT_BYTES,
  resolveWindowsTaskkillPath,
  runCommandHook,
  sendPosixGroupSignal,
  terminatePosixProcessGroup,
  terminateWindowsProcessTree,
  type PosixChildProcessLike,
  type WindowsChildProcessLike,
  type WindowsKillerProcessLike,
} from "./command-runner.js";

test.skipIf(process.platform === "win32")("runCommandHook parses allow stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-cmd-"));
  const scriptPath = join(dir, "allow.sh");
  await writeFile(
    scriptPath,
    `#!/bin/bash
cat > /dev/null
echo '{"permission":"allow"}'
`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);

  const result = await runCommandHook({
    definition: {
      command: "allow.sh",
      configDir: dir,
      scope: "user",
      timeout: 5,
    },
    inputJson: '{"hookEventName":"preToolUse"}',
  });

  assert.equal(result.denied, false);
  assert.equal(result.effectiveOutput?.permission, "allow");
  assert.equal(result.record.exitCode, 0);
});

test.skipIf(process.platform === "win32")("runCommandHook parses ask stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-ask-"));
  const scriptPath = join(dir, "ask.sh");
  await writeFile(
    scriptPath,
    `#!/bin/bash
cat > /dev/null
echo '{"permission":"ask","userMessage":"please confirm"}'
`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);

  const result = await runCommandHook({
    definition: {
      command: "ask.sh",
      configDir: dir,
      scope: "user",
      timeout: 5,
    },
    inputJson: '{"hookEventName":"preToolUse"}',
  });

  assert.equal(result.denied, false);
  assert.equal(result.effectiveOutput?.permission, "ask");
  assert.equal(result.effectiveOutput?.userMessage, "please confirm");
});

test.skipIf(process.platform === "win32")("runCommandHook treats exit code 2 as deny", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-deny-"));
  const scriptPath = join(dir, "deny.sh");
  await writeFile(
    scriptPath,
    `#!/bin/bash
cat > /dev/null
exit 2
`,
    "utf8",
  );
  await chmod(scriptPath, 0o755);

  const result = await runCommandHook({
    definition: {
      command: "deny.sh",
      configDir: dir,
      scope: "user",
      timeout: 5,
    },
    inputJson: "{}",
  });

  assert.equal(result.denied, true);
  assert.equal(result.record.exitCode, 2);
});

test("runCommandHook failClosed blocks on crash", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-fail-"));
  const result = await runCommandHook({
    definition: {
      command: "missing.sh",
      configDir: dir,
      scope: "user",
      timeout: 5,
      failClosed: true,
    },
    inputJson: "{}",
  });

  assert.equal(result.denied, true);
  assert.equal(result.record.failed, true);
});

test.skipIf(process.platform === "win32")(
  "runCommandHook treats zero timeout as default duration",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-timeout-zero-"));
    const scriptPath = join(dir, "slow.sh");
    await writeFile(
      scriptPath,
      `#!/bin/bash
cat > /dev/null
sleep 0.05
echo '{}'
`,
      "utf8",
    );
    await chmod(scriptPath, 0o755);

    const result = await runCommandHook({
      definition: {
        command: "slow.sh",
        configDir: dir,
        scope: "user",
        timeout: 0,
      },
      inputJson: "{}",
    });

    assert.equal(result.record.timedOut, false);
    assert.equal(result.record.failed, false);
  },
);

test("runCommandHook rejects escaped relative command paths when failClosed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spirit-hook-escape-"));
  const result = await runCommandHook({
    definition: {
      command: "../outside.sh",
      configDir: dir,
      scope: "user",
      timeout: 5,
      failClosed: true,
    },
    inputJson: "{}",
  });

  assert.equal(result.denied, true);
  assert.match(result.record.stderr ?? "", /config directory/i);
});

test.skipIf(process.platform === "win32")(
  "runCommandHook failClosed blocks on invalid stdout json",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-invalid-json-"));
    const scriptPath = join(dir, "bad-json.sh");
    await writeFile(
      scriptPath,
      `#!/bin/bash
cat > /dev/null
echo 'not-json'
`,
      "utf8",
    );
    await chmod(scriptPath, 0o755);

    const result = await runCommandHook({
      definition: {
        command: "bad-json.sh",
        configDir: dir,
        scope: "user",
        timeout: 5,
        failClosed: true,
      },
      inputJson: "{}",
    });

    assert.equal(result.denied, true);
    assert.equal(result.effectiveOutput?.permission, "deny");
  },
);

test.skipIf(process.platform === "win32")(
  "runCommandHook passes sanitized environment to hook subprocess",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-env-"));
    const prevSecret = process.env.SPIRIT_SERVER_TOKEN;
    const prevAllowed = process.env.SPIRIT_HOOK_TEST_FLAG;
    process.env.SPIRIT_SERVER_TOKEN = "secret-token-value";
    process.env.SPIRIT_HOOK_TEST_FLAG = "allowed-flag-value";

    try {
      const scriptPath = join(dir, "check-env.sh");
      await writeFile(
        scriptPath,
        `#!/bin/bash
cat > /dev/null
printf '{"additionalContext":"flag=%s;secret=%s"}\n' "$SPIRIT_HOOK_TEST_FLAG" "$SPIRIT_SERVER_TOKEN"
`,
        "utf8",
      );
      await chmod(scriptPath, 0o755);

      const result = await runCommandHook({
        definition: {
          command: "check-env.sh",
          configDir: dir,
          scope: "user",
          timeout: 5,
        },
        inputJson: "{}",
      });

      assert.equal(result.record.failed, false);
      assert.equal(result.effectiveOutput?.additionalContext, "flag=allowed-flag-value;secret=");
    } finally {
      if (prevSecret === undefined) {
        delete process.env.SPIRIT_SERVER_TOKEN;
      } else {
        process.env.SPIRIT_SERVER_TOKEN = prevSecret;
      }
      if (prevAllowed === undefined) {
        delete process.env.SPIRIT_HOOK_TEST_FLAG;
      } else {
        process.env.SPIRIT_HOOK_TEST_FLAG = prevAllowed;
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "runCommandHook rejects oversized stdout and denies when failClosed",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-stdout-cap-"));
    try {
      const scriptPath = join(dir, "big-stdout.mjs");
      await writeFile(
        scriptPath,
        `#!${process.execPath}
process.stdin.resume();
const payload = "a".repeat(${String(HOOK_MAX_STDOUT_BYTES + 4096)});
process.stdout.write(JSON.stringify({ permission: "allow", additionalContext: payload }));
`,
        "utf8",
      );
      await chmod(scriptPath, 0o755);

      const closedResult = await runCommandHook({
        definition: {
          command: "big-stdout.mjs",
          configDir: dir,
          scope: "user",
          timeout: 5,
          failClosed: true,
        },
        inputJson: "{}",
      });

      assert.equal(closedResult.denied, true);
      assert.equal(closedResult.record.failed, true);
      assert.equal(closedResult.record.stdout, null);
      assert.equal(closedResult.effectiveOutput?.permission, "deny");
      assert.equal(
        closedResult.effectiveOutput?.userMessage,
        "Hook stdout exceeded maximum allowed size.",
      );

      const openResult = await runCommandHook({
        definition: {
          command: "big-stdout.mjs",
          configDir: dir,
          scope: "user",
          timeout: 5,
          failClosed: false,
        },
        inputJson: "{}",
      });

      assert.equal(openResult.denied, false);
      assert.equal(openResult.record.failed, true);
      assert.equal(openResult.record.stdout, null);
      assert.equal(openResult.effectiveOutput, null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "runCommandHook bounds stderr within HOOK_MAX_STDERR_BYTES",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-stderr-cap-"));
    try {
      const scriptPath = join(dir, "big-stderr.mjs");
      await writeFile(
        scriptPath,
        `#!${process.execPath}
process.stdin.resume();
const chunk = Buffer.alloc(65536, "e");
for (let i = 0; i < 24; i += 1) {
  process.stderr.write(chunk);
}
process.stdout.write('{"permission":"allow"}');
`,
        "utf8",
      );
      await chmod(scriptPath, 0o755);

      const result = await runCommandHook({
        definition: {
          command: "big-stderr.mjs",
          configDir: dir,
          scope: "user",
          timeout: 5,
        },
        inputJson: "{}",
      });

      assert.equal(result.record.failed, false);
      assert.equal(result.effectiveOutput?.permission, "allow");
      const stderr = result.record.stderr ?? "";
      assert.ok(stderr.includes("[hook stderr truncated]"));
      assert.ok(Buffer.byteLength(stderr, "utf8") <= HOOK_MAX_STDERR_BYTES);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "runCommandHook ignores EPIPE when hook exits before reading stdin",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-epipe-"));
    try {
      const scriptPath = join(dir, "instant-exit.sh");
      await writeFile(
        scriptPath,
        `#!/bin/bash
exit 0
`,
        "utf8",
      );
      await chmod(scriptPath, 0o755);

      const largeInput = JSON.stringify({ payload: "x".repeat(512 * 1024) });
      const result = await runCommandHook({
        definition: {
          command: "instant-exit.sh",
          configDir: dir,
          scope: "user",
          timeout: 5,
        },
        inputJson: largeInput,
      });

      assert.equal(result.record.exitCode, 0);
      assert.equal(result.record.failed, false);
      assert.equal(result.denied, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "runCommandHook marks timedOut and denies on failClosed timeout",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-hook-timeout-"));
    try {
      const scriptPath = join(dir, "hang.sh");
      await writeFile(
        scriptPath,
        `#!/bin/bash
sleep 10
`,
        "utf8",
      );
      await chmod(scriptPath, 0o755);

      const result = await runCommandHook({
        definition: {
          command: "hang.sh",
          configDir: dir,
          scope: "user",
          timeout: 0.2,
          failClosed: true,
        },
        inputJson: "{}",
      });

      assert.equal(result.record.timedOut, true);
      assert.equal(result.record.failed, true);
      assert.equal(result.denied, true);
      assert.equal(result.effectiveOutput?.userMessage, "Hook timed out.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

function createErrnoError(code: string): NodeJS.ErrnoException {
  const error = new Error(`mock ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

class FakePosixChild extends EventEmitter implements PosixChildProcessLike {
  readonly pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly receivedSignals: Array<NodeJS.Signals | number | undefined> = [];

  constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.receivedSignals.push(signal);
    return true;
  }

  markExited(signal: NodeJS.Signals | null = null, exitCode: number | null = null): void {
    this.signalCode = signal;
    this.exitCode = exitCode;
    this.emit("exit");
  }
}

class FakeKillerProcess extends EventEmitter implements WindowsKillerProcessLike {
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

test("sendPosixGroupSignal returns tri-state signaled, esrch, and error", () => {
  const calls: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
  assert.equal(
    sendPosixGroupSignal(4242, "SIGTERM", (pid, signal) => {
      calls.push({ pid, signal });
    }),
    "signaled",
  );
  assert.deepEqual(calls, [{ pid: -4242, signal: "SIGTERM" }]);

  assert.equal(
    sendPosixGroupSignal(4242, "SIGTERM", () => {
      throw createErrnoError("ESRCH");
    }),
    "esrch",
  );

  assert.equal(
    sendPosixGroupSignal(4242, "SIGKILL", () => {
      throw createErrnoError("EPERM");
    }),
    "error",
  );
});

test("terminatePosixProcessGroup treats ESRCH on SIGTERM as already gone without fallback kill", async () => {
  const child = new FakePosixChild(5001);
  const groupCalls: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];

  await terminatePosixProcessGroup(child, {
    killProcess(pid, signal) {
      groupCalls.push({ pid, signal });
      throw createErrnoError("ESRCH");
    },
    graceMs: 20,
    reapPollMs: 5,
    reapMaxWaitMs: 50,
  });

  assert.deepEqual(groupCalls, [{ pid: -5001, signal: "SIGTERM" }]);
  assert.deepEqual(child.receivedSignals, []);
});

test("terminatePosixProcessGroup falls back to direct child signals on EPERM and polls direct PID liveness", async () => {
  const child = new FakePosixChild(5002);
  const killCalls: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
  let directProbes = 0;

  await terminatePosixProcessGroup(child, {
    killProcess(pid, signal) {
      killCalls.push({ pid, signal });
      if (pid < 0) {
        throw createErrnoError("EPERM");
      }
      if (pid === 5002 && signal === 0) {
        directProbes += 1;
        if (directProbes >= 2) {
          throw createErrnoError("ESRCH");
        }
      }
    },
    graceMs: 15,
    reapPollMs: 5,
    reapMaxWaitMs: 200,
  });

  assert.deepEqual(child.receivedSignals, ["SIGTERM", "SIGKILL"]);
  assert.ok(killCalls.some((call) => call.pid === -5002 && call.signal === "SIGTERM"));
  assert.ok(killCalls.some((call) => call.pid === -5002 && call.signal === "SIGKILL"));
  assert.ok(
    killCalls.some((call) => call.pid === 5002 && call.signal === 0),
    "Expected direct PID liveness probe during reap wait",
  );
  assert.equal(directProbes, 2);
});

test("terminatePosixProcessGroup falls back to direct child SIGKILL when group SIGKILL fails with EPERM", async () => {
  const child = new FakePosixChild(5003);

  const originalKill = child.kill.bind(child);
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    const ok = originalKill(signal);
    if (signal === "SIGKILL") {
      setTimeout(() => {
        child.markExited("SIGKILL", null);
      }, 10);
    }
    return ok;
  };

  await terminatePosixProcessGroup(child, {
    killProcess(pid, signal) {
      if (pid === -5003 && signal === "SIGTERM") {
        return;
      }
      if (pid === -5003 && signal === "SIGKILL") {
        throw createErrnoError("EPERM");
      }
      if (pid === 5003 && signal === 0) {
        return;
      }
    },
    graceMs: 15,
    reapPollMs: 5,
    reapMaxWaitMs: 200,
  });

  assert.deepEqual(child.receivedSignals, ["SIGKILL"]);
});

test("resolveWindowsTaskkillPath prefers SystemRoot System32 taskkill.exe and falls back to taskkill", () => {
  const expectedFromSystemRoot = path.join("D:\\Win", "System32", "taskkill.exe");
  assert.equal(
    resolveWindowsTaskkillPath(
      { SystemRoot: "D:\\Win", WINDIR: "C:\\Win" },
      (candidate) => candidate === expectedFromSystemRoot,
    ),
    expectedFromSystemRoot,
  );

  const expectedFromWinDir = path.join("E:\\WinDir", "System32", "taskkill.exe");
  assert.equal(
    resolveWindowsTaskkillPath(
      { WINDIR: "E:\\WinDir" },
      (candidate) => candidate === expectedFromWinDir,
    ),
    expectedFromWinDir,
  );

  const expectedDefault = path.join("C:\\Windows", "System32", "taskkill.exe");
  assert.equal(
    resolveWindowsTaskkillPath({}, (candidate) => candidate === expectedDefault),
    expectedDefault,
  );

  assert.equal(
    resolveWindowsTaskkillPath({ SystemRoot: "D:\\Win" }, () => false),
    "taskkill",
  );
});

test("terminateWindowsProcessTree skips fallback kill on exit 0 and invokes fallback kill on non-zero close", async () => {
  const spawnedCommands: string[] = [];
  const expectedTaskkill = path.join("C:\\Windows", "System32", "taskkill.exe");

  let successFallbackCount = 0;
  const successChild: WindowsChildProcessLike = {
    pid: 6001,
    kill() {
      successFallbackCount += 1;
      return true;
    },
  };
  await terminateWindowsProcessTree(successChild, {
    env: { SystemRoot: "C:\\Windows" },
    fileExists: (candidate) => candidate === expectedTaskkill,
    spawnKiller(command) {
      spawnedCommands.push(command);
      const killer = new FakeKillerProcess();
      queueMicrotask(() => {
        killer.emit("close", 0, null);
      });
      return killer;
    },
  });
  assert.equal(successFallbackCount, 0);
  assert.deepEqual(spawnedCommands, [expectedTaskkill]);

  let nonZeroFallbackCount = 0;
  const nonZeroChild: WindowsChildProcessLike = {
    pid: 6002,
    kill() {
      nonZeroFallbackCount += 1;
      return true;
    },
  };
  await terminateWindowsProcessTree(nonZeroChild, {
    env: { SystemRoot: "C:\\Windows" },
    fileExists: () => false,
    spawnKiller(command) {
      spawnedCommands.push(command);
      const killer = new FakeKillerProcess();
      queueMicrotask(() => {
        killer.emit("close", 128, null);
      });
      return killer;
    },
  });
  assert.equal(nonZeroFallbackCount, 1);
  assert.deepEqual(spawnedCommands, [expectedTaskkill, "taskkill"]);

  let nullCodeFallbackCount = 0;
  const nullCodeChild: WindowsChildProcessLike = {
    pid: 6003,
    kill() {
      nullCodeFallbackCount += 1;
      return true;
    },
  };
  await terminateWindowsProcessTree(nullCodeChild, {
    env: { SystemRoot: "C:\\Windows" },
    fileExists: () => false,
    spawnKiller() {
      const killer = new FakeKillerProcess();
      queueMicrotask(() => {
        killer.emit("close", null, "SIGTERM");
      });
      return killer;
    },
  });
  assert.equal(nullCodeFallbackCount, 1);
});
