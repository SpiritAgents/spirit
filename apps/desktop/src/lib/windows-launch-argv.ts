import { product } from "@spiritagent/product";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Internal Electron custom protocol hosts that must never be treated as external deep-link commands. */
const INTERNAL_PROTOCOL_HOSTS = new Set(["extension-ui", "local-video", "mcp-app"]);

export type WindowsLaunchAction =
  | { kind: "new-session" }
  | { kind: "open-session"; sessionId: string }
  | { kind: "open-settings" }
  | { kind: "focus" };

/** The session ID a Jump List or deep-link entry may carry; anything else is rejected. */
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

function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function resolveDeepLinkCommand(
  command: string,
  segments: readonly string[],
  searchParams: URLSearchParams,
): WindowsLaunchAction | null {
  if (INTERNAL_PROTOCOL_HOSTS.has(command)) {
    return null;
  }
  if (command === "" && segments.length === 0) {
    return { kind: "focus" };
  }
  if ((command === "focus" || command === "open") && segments.length === 0) {
    return { kind: "focus" };
  }
  if ((command === "new-session" || command === "new") && segments.length === 0) {
    return { kind: "new-session" };
  }
  if (command === "settings" && segments.length === 0) {
    return { kind: "open-settings" };
  }
  if (command === "session" || command === "sessions" || command === "open-session") {
    if (segments.length === 1) {
      const decoded = decodePathSegment(segments[0]!);
      if (!decoded) {
        return null;
      }
      const sessionId = parseJumpListSessionId(decoded);
      return sessionId ? { kind: "open-session", sessionId } : null;
    }
    if (segments.length === 0) {
      const idParam = searchParams.get("id");
      if (!idParam) {
        return null;
      }
      const sessionId = parseJumpListSessionId(idParam);
      return sessionId ? { kind: "open-session", sessionId } : null;
    }
    return null;
  }
  return null;
}

/**
 * Parses a deep-link URL using the product URL protocol (e.g. `spirit://new-session`,
 * `spirit://session/<uuid>`, `spirit://settings`, or `spirit://`).
 * Rejects non-matching schemes, internal asset/extension hosts, and malformed session IDs.
 */
export function parseSpiritProtocolUrl(
  rawUrl: string,
  scheme: string = product.urlProtocol,
): WindowsLaunchAction | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const expectedScheme = `${scheme.toLowerCase()}:`;
  if (parsed.protocol.toLowerCase() !== expectedScheme) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  if (host === "" && segments.length > 0) {
    return resolveDeepLinkCommand(
      segments[0]!.toLowerCase(),
      segments.slice(1),
      parsed.searchParams,
    );
  }
  return resolveDeepLinkCommand(host, segments, parsed.searchParams);
}

export function parseWindowsLaunchArgv(
  argv: readonly string[],
  scheme: string = product.urlProtocol,
): WindowsLaunchAction | null {
  const protocolPrefix = `${scheme.toLowerCase()}://`;
  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index];
    if (!entry) {
      continue;
    }
    if (entry === "--new-session") {
      return { kind: "new-session" };
    }
    if (entry.startsWith("--session=")) {
      return null;
    }
    if (entry === "--session") {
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
    if (entry.toLowerCase().startsWith(protocolPrefix)) {
      const action = parseSpiritProtocolUrl(entry, scheme);
      if (action) {
        return action;
      }
    }
  }
  return null;
}
