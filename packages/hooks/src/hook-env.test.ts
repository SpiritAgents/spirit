import assert from "node:assert/strict";
import { test } from "vitest";

import { buildHookEnvironment } from "./hook-env.js";

test("buildHookEnvironment keeps allowlisted POSIX vars and safe prefixes", () => {
  const source: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/home/dev",
    USER: "dev",
    LOGNAME: "dev",
    SHELL: "/bin/bash",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    LANG: "en_US.UTF-8",
    LANGUAGE: "en_US:en",
    TZ: "UTC",
    TMPDIR: "/var/tmp",
    TEMP: "/var/tmp",
    TMP: "/var/tmp",
    PWD: "/workspace",
    SHLVL: "1",
    CI: "true",
    NODE_ENV: "production",
    NODE_OPTIONS: "--require /tmp/evil-loader.cjs",
    NODE_EXTRA_CA_CERTS: "/etc/ssl/ca.pem",
    SSL_CERT_FILE: "/etc/ssl/cert.pem",
    SSL_CERT_DIR: "/etc/ssl/certs",
    XDG_CONFIG_HOME: "/home/dev/.config",
    XDG_DATA_HOME: "/home/dev/.local/share",
    XDG_CACHE_HOME: "/home/dev/.cache",
    XDG_RUNTIME_DIR: "/run/user/1000",
    XDG_STATE_HOME: "/home/dev/.local/state",
    LC_ALL: "en_US.UTF-8",
    LC_CTYPE: "UTF-8",
    SPIRIT_HOOK_EVENT: "preToolUse",
    SPIRIT_HOOK_CUSTOM: "enabled",
    UNDEFINED_ALLOWED: undefined,
    SPIRIT_SERVER_TOKEN: "secret-server-token",
    SPIRIT_API_KEY: "secret-api-key",
    SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
    CUSTOM_SECRET: "do-not-leak",
  };

  const result = buildHookEnvironment(source, "linux");

  assert.equal(result.PATH, "/usr/bin:/bin");
  assert.equal(result.HOME, "/home/dev");
  assert.equal(result.XDG_STATE_HOME, "/home/dev/.local/state");
  assert.equal(result.LC_ALL, "en_US.UTF-8");
  assert.equal(result.LC_CTYPE, "UTF-8");
  assert.equal(result.SPIRIT_HOOK_EVENT, "preToolUse");
  assert.equal(result.SPIRIT_HOOK_CUSTOM, "enabled");

  assert.equal("SPIRIT_SERVER_TOKEN" in result, false);
  assert.equal("SPIRIT_API_KEY" in result, false);
  assert.equal("SSH_AUTH_SOCK" in result, false);
  assert.equal("CUSTOM_SECRET" in result, false);
  assert.equal("UNDEFINED_ALLOWED" in result, false);
  assert.equal("NODE_OPTIONS" in result, false);
  assert.equal("PWD" in result, false);
});

test("buildHookEnvironment enforces case sensitivity on POSIX and rejects bare prefixes", () => {
  const source: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    path: "/malicious/bin",
    LC_ALL: "C",
    lc_all: "C",
    LC_: "bare",
    SPIRIT_HOOK_MODE: "strict",
    spirit_hook_mode: "lowercase",
    SPIRIT_HOOK_: "bare",
    SystemRoot: "C:\\Windows",
    COMSPEC: "C:\\Windows\\System32\\cmd.exe",
  };

  const result = buildHookEnvironment(source, "darwin");

  assert.deepEqual(result, {
    PATH: "/usr/bin",
    LC_ALL: "C",
    SPIRIT_HOOK_MODE: "strict",
  });
});

test("buildHookEnvironment matches Windows essentials and prefixes case-insensitively", () => {
  const source: NodeJS.ProcessEnv = {
    Path: "C:\\Windows\\System32",
    SystemRoot: "C:\\Windows",
    WinDir: "C:\\Windows",
    ComSpec: "C:\\Windows\\System32\\cmd.exe",
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    UserProfile: "C:\\Users\\dev",
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\dev",
    AppData: "C:\\Users\\dev\\AppData\\Roaming",
    LocalAppData: "C:\\Users\\dev\\AppData\\Local",
    ProgramData: "C:\\ProgramData",
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    CommonProgramFiles: "C:\\Program Files\\Common Files",
    "CommonProgramFiles(x86)": "C:\\Program Files (x86)\\Common Files",
    NUMBER_OF_PROCESSORS: "8",
    OS: "Windows_NT",
    PROCESSOR_ARCHITECTURE: "AMD64",
    SystemDrive: "C:",
    lc_ctype: "en_US.UTF-8",
    spirit_hook_flag: "1",
    Spirit_Server_Token: "secret",
    Provider_Api_Key: "secret-key",
    SSH_AUTH_SOCK: "\\\\.\\pipe\\openssh-ssh-agent",
    Node_Options: "--require C:\\evil.cjs",
    Pwd: "C:\\host-daemon",
  };

  const result = buildHookEnvironment(source, "win32");

  assert.equal(result.Path, "C:\\Windows\\System32");
  assert.equal(result.SystemRoot, "C:\\Windows");
  assert.equal(result.ComSpec, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(result["ProgramFiles(x86)"], "C:\\Program Files (x86)");
  assert.equal(result["CommonProgramFiles(x86)"], "C:\\Program Files (x86)\\Common Files");
  assert.equal(result.lc_ctype, "en_US.UTF-8");
  assert.equal(result.spirit_hook_flag, "1");

  assert.equal("Spirit_Server_Token" in result, false);
  assert.equal("Provider_Api_Key" in result, false);
  assert.equal("SSH_AUTH_SOCK" in result, false);
  assert.equal("Node_Options" in result, false);
  assert.equal("Pwd" in result, false);
});
