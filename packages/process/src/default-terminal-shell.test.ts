import assert from "node:assert/strict";
import { exec as execCallback } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { promisify } from "node:util";

import {
  defaultInteractiveShellArgs,
  defaultShellForPty,
  isWindowsPowerShellExecutable,
  prepareShellForHostExecution,
  shellDisplayNameForResolvedShell,
  shellRunCommandArgs,
} from "./default-terminal-shell.js";
import { detectShellForTools } from "./environment.js";

const exec = promisify(execCallback);

test.skipIf(process.platform !== "win32")(
  "defaultShellForPty: Windows prefers pwsh or powershell, not just cmd",
  () => {
    const prev = process.env.SPIRIT_TERMINAL_SHELL;
    delete process.env.SPIRIT_TERMINAL_SHELL;
    try {
      const { file } = defaultShellForPty();
      assert.ok(existsSync(file), `shell path should exist: ${file}`);
      const base = path.basename(file).toLowerCase();
      assert.ok(
        base === "pwsh.exe" || base === "powershell.exe" || base === "cmd.exe",
        `unexpected shell: ${file}`,
      );
      const programFiles = process.env.ProgramFiles || "C:\\Program Files";
      const pwsh7 = path.join(programFiles, "PowerShell", "7", "pwsh.exe");
      if (existsSync(pwsh7)) {
        assert.equal(path.normalize(file), path.normalize(pwsh7));
      }
    } finally {
      if (prev === undefined) {
        delete process.env.SPIRIT_TERMINAL_SHELL;
      } else {
        process.env.SPIRIT_TERMINAL_SHELL = prev;
      }
    }
  },
);

test.skipIf(process.platform !== "win32")(
  "detectShellForTools: Windows result matches defaultShellForPty resolution",
  () => {
    const prev = process.env.SPIRIT_TERMINAL_SHELL;
    delete process.env.SPIRIT_TERMINAL_SHELL;
    try {
      const { file } = defaultShellForPty();
      const detected = detectShellForTools();
      assert.equal(detected.shellDisplayName, shellDisplayNameForResolvedShell(file));
      const base = path.basename(file).toLowerCase();
      if (base === "pwsh.exe") {
        assert.match(detected.shellDisplayName, /pwsh/i);
      }
      if (base === "cmd.exe") {
        assert.match(detected.shellDisplayName, /cmd/i);
      }
    } finally {
      if (prev === undefined) {
        delete process.env.SPIRIT_TERMINAL_SHELL;
      } else {
        process.env.SPIRIT_TERMINAL_SHELL = prev;
      }
    }
  },
);

test.skipIf(process.platform !== "win32")(
  "prepareShellForHostExecution: PowerShell subprocess can output UTF-8 Chinese",
  async () => {
    const { file } = defaultShellForPty();
    if (!isWindowsPowerShellExecutable(file)) {
      return;
    }
    const sample = "你好，Spirit 中文输出测试";
    const command = prepareShellForHostExecution(file, `Write-Output "${sample}"`);
    const result = await exec(command, {
      shell: file,
      windowsHide: true,
      encoding: "utf8",
    });
    assert.equal(String(result.stdout).trim(), sample);
  },
);

test("shellRunCommandArgs picks the run-command prefix per shell flavor", () => {
  assert.deepEqual(shellRunCommandArgs("/usr/local/bin/pwsh.exe"), [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
  ]);
  assert.deepEqual(shellRunCommandArgs("/system/powershell.exe"), [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
  ]);
  assert.deepEqual(shellRunCommandArgs("/system/cmd.exe"), ["/d", "/s", "/c"]);
  assert.deepEqual(shellRunCommandArgs("/bin/zsh"), ["-c"]);
  assert.deepEqual(shellRunCommandArgs("/usr/bin/fish"), ["-c"]);
});

test("defaultInteractiveShellArgs enables login shell (-l) for POSIX/fish shells on darwin only", () => {
  for (const shellPath of ["/bin/zsh", "/bin/bash", "/opt/homebrew/bin/fish", "/bin/sh"]) {
    assert.deepEqual(defaultInteractiveShellArgs(shellPath, "darwin"), ["-l"], shellPath);
    assert.deepEqual(defaultInteractiveShellArgs(shellPath, "linux"), [], shellPath);
    assert.deepEqual(defaultInteractiveShellArgs(shellPath, "win32"), [], shellPath);
  }
  assert.deepEqual(defaultInteractiveShellArgs("/usr/local/bin/custom-wrapper", "darwin"), []);
});

test.skipIf(process.platform !== "darwin")(
  "defaultShellForPty: macOS returns login args for default POSIX shell",
  () => {
    const prevOverride = process.env.SPIRIT_TERMINAL_SHELL;
    const prevShell = process.env.SHELL;
    delete process.env.SPIRIT_TERMINAL_SHELL;
    process.env.SHELL = "/bin/zsh";
    try {
      const resolved = defaultShellForPty();
      assert.equal(resolved.file, "/bin/zsh");
      assert.deepEqual(resolved.args, ["-l"]);
    } finally {
      if (prevOverride === undefined) {
        delete process.env.SPIRIT_TERMINAL_SHELL;
      } else {
        process.env.SPIRIT_TERMINAL_SHELL = prevOverride;
      }
      if (prevShell === undefined) {
        delete process.env.SHELL;
      } else {
        process.env.SHELL = prevShell;
      }
    }
  },
);
