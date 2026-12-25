const previewPaths = [
  "SPIRIT_DATA_DIR",
  "SPIRIT_SERVER_DATA_DIR",
  "SPIRIT_WORKSPACE_ROOT",
] as const;

// Agent shells may run in a separate daemon, so carry the original paths across
// process boundaries until we build the environment for a user command.
export function applyPreviewPaths(
  env: NodeJS.ProcessEnv,
  paths: Record<(typeof previewPaths)[number], string>,
): void {
  for (const key of previewPaths) {
    const originalKey = `SPIRIT_PREVIEW_ORIGINAL_${key}`;
    const original = env[key];
    if (original === undefined) delete env[originalKey];
    else env[originalKey] = original;
    env[key] = paths[key];
  }
}

export function buildUserShellEnvironment(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (baseEnv.SPIRIT_PREVIEW_ID && key.startsWith("SPIRIT_PREVIEW_")) continue;
    if (typeof value === "string") env[key] = value;
  }
  if (baseEnv.SPIRIT_PREVIEW_ID) {
    for (const key of previewPaths) {
      const original = baseEnv[`SPIRIT_PREVIEW_ORIGINAL_${key}`];
      if (original === undefined) delete env[key];
      else env[key] = original;
    }
  }
  return env;
}
