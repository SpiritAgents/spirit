const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type WindowsLaunchAction =
  | { kind: "new-session" }
  | { kind: "open-session"; sessionId: string };

/** The session ID a Jump List entry may carry; anything else is rejected. */
export function parseJumpListSessionId(value: string): string | null {
  const trimmed = value.trim();
  return SESSION_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function buildJumpListSessionLaunchArgs(sessionId: string): string {
  return `--session "${sessionId}"`;
}

export function buildJumpListNewSessionLaunchArgs(): string {
  return "--new-session";
}

export function parseWindowsLaunchArgv(argv: readonly string[]): WindowsLaunchAction | null {
  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index];
    if (entry === "--new-session") {
      return { kind: "new-session" };
    }
    if (entry.startsWith("--session=")) {
      return null;
    }
    if (entry !== "--session") {
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      return null;
    }
    const sessionId = parseJumpListSessionId(value);
    if (!sessionId) {
      return null;
    }
    return { kind: "open-session", sessionId };
  }
  return null;
}
