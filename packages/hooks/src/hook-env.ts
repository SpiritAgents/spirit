const COMMON_ALLOWED_ENV_VARS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SHLVL",
  "CI",
  "NODE_ENV",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
]);

const WINDOWS_ALLOWED_ENV_VARS: ReadonlySet<string> = new Set([
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
]);

const ALLOWED_ENV_PREFIXES: readonly string[] = ["LC_", "SPIRIT_HOOK_"];

function isAllowedHookEnvKey(key: string, platform: NodeJS.Platform): boolean {
  const isWindows = platform === "win32";
  const normalized = isWindows ? key.toUpperCase() : key;

  if (COMMON_ALLOWED_ENV_VARS.has(normalized)) {
    return true;
  }
  if (isWindows && WINDOWS_ALLOWED_ENV_VARS.has(normalized)) {
    return true;
  }

  for (const prefix of ALLOWED_ENV_PREFIXES) {
    if (normalized.startsWith(prefix) && normalized.length > prefix.length) {
      return true;
    }
  }

  return false;
}

/**
 * Builds a sanitized environment for hook subprocesses using an explicit allowlist
 * and safe prefix rules so host secrets and provider credentials are never inherited.
 */
export function buildHookEnvironment(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) {
      continue;
    }
    if (isAllowedHookEnvKey(key, platform)) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}
