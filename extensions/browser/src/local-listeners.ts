import { execFile } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { promisify } from "node:util";
import { product } from "@spiritagent/product";

const execFileAsync = promisify(execFile);

export type LocalListeningEndpoint = {
  port: number;
  address?: string;
  processName?: string;
  /** Reachable URL discovered by probing (http or https) */
  url?: string;
  /** Title extracted from the HTML <title> during probing */
  title?: string;
};

type RawListener = {
  address: string;
  port: number;
  processName?: string;
};

const SCAN_TIMEOUT_MS = 5_000;
const HTTP_PROBE_TIMEOUT_MS = 400;
const HTTP_PROBE_BATCH_SIZE = 32;
const PROBE_BODY_LIMIT_BYTES = 64 * 1024;

export function isHtmlContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return base === "text/html" || base === "application/xhtml+xml";
}

export function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match?.[1]) {
    return null;
  }
  const text = match[1]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, "")
    .trim();
  if (!text) {
    return null;
  }
  return decodeHtmlEntities(text);
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export function isLikelyWebPage(contentType: string | undefined, body: string): boolean {
  if (isHtmlContentType(contentType)) {
    return true;
  }
  return extractHtmlTitle(body) != null;
}

interface ProbeOutcome {
  result: { url: string; title?: string } | null;
  connRefused: boolean;
}

const TITLE_CLOSE_RE = /<\/title>/i;

function probeHttpUrlWithStatus(
  url: string,
  timeoutMs = HTTP_PROBE_TIMEOUT_MS,
  _redirectsLeft = 3,
  signal?: AbortSignal,
): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let activeReq: http.ClientRequest | undefined;

    const cleanup = () => {
      if (deadlineTimer !== undefined) {
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (outcome: ProbeOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = () => {
      activeReq?.destroy();
      finish({ result: null, connRefused: false });
    };

    if (signal?.aborted) {
      finish({ result: null, connRefused: false });
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      finish({ result: null, connRefused: false });
      return;
    }

    const startedAt = Date.now();
    // Enforce a hard wall-clock deadline in addition to socket inactivity timeout so slow
    // trickling streams cannot hold a probe open indefinitely.
    deadlineTimer = setTimeout(() => {
      activeReq?.destroy();
      finish({ result: null, connRefused: false });
    }, timeoutMs);
    deadlineTimer.unref?.();

    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        timeout: timeoutMs,
        rejectUnauthorized: false,
        headers: {
          Accept: "text/html,application/xhtml+xml,*/*",
          "User-Agent": `${encodeURIComponent(product.name)}-Browser-LocalProbe/1.0`,
        },
      },
      (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          const location = Array.isArray(res.headers.location)
            ? res.headers.location[0]
            : res.headers.location;
          res.destroy();
          if (location && _redirectsLeft > 0) {
            let redirectUrl: URL;
            try {
              redirectUrl = new URL(location, url);
            } catch {
              finish({ result: null, connRefused: false });
              return;
            }
            const host = redirectUrl.hostname.toLowerCase();
            const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
            if (
              host === "127.0.0.1" ||
              host === "localhost" ||
              host === "::1" ||
              host === "[::1]"
            ) {
              settled = true;
              cleanup();
              resolve(
                probeHttpUrlWithStatus(
                  redirectUrl.toString(),
                  remainingMs,
                  _redirectsLeft - 1,
                  signal,
                ),
              );
            } else {
              finish({ result: null, connRefused: false });
            }
          } else {
            finish({ result: null, connRefused: false });
          }
          return;
        }

        const contentTypeHeader = res.headers["content-type"];
        const contentType = Array.isArray(contentTypeHeader)
          ? contentTypeHeader[0]
          : contentTypeHeader;

        // Abort non-HTML/non-plain-text responses (SSE, JSON APIs, binary/media streams, etc.)
        // on headers so they never download bodies or hang waiting for stream completion.
        // Keep `text/plain` eligible for the `<title>` fallback under the 64 KiB + deadline cap.
        const baseContentType = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
        if (
          baseContentType &&
          !isHtmlContentType(contentType) &&
          baseContentType !== "text/plain"
        ) {
          req.destroy();
          finish({ result: null, connRefused: false });
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;

        const concludeWithBody = (body: string) => {
          if (!isLikelyWebPage(contentType, body)) {
            finish({ result: null, connRefused: false });
            return;
          }
          const title = extractHtmlTitle(body) ?? undefined;
          finish({ result: { url, title }, connRefused: false });
        };

        res.on("data", (chunk: Buffer) => {
          if (settled) {
            return;
          }
          const remaining = PROBE_BODY_LIMIT_BYTES - size;
          if (remaining <= 0) {
            req.destroy();
            return;
          }
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          chunks.push(slice);
          size += slice.length;

          const reachedCap = size >= PROBE_BODY_LIMIT_BYTES;
          const body = Buffer.concat(chunks).toString("utf8");
          if (TITLE_CLOSE_RE.test(body) || reachedCap) {
            concludeWithBody(body);
            req.destroy();
          }
        });

        res.on("end", () => {
          if (settled) {
            return;
          }
          concludeWithBody(Buffer.concat(chunks).toString("utf8"));
        });

        res.on("error", () => finish({ result: null, connRefused: false }));
      },
    );
    activeReq = req;
    req.on("timeout", () => {
      req.destroy();
      finish({ result: null, connRefused: false });
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      finish({ result: null, connRefused: error.code === "ECONNREFUSED" });
    });
    req.end();
  });
}

export function probeHttpUrl(
  url: string,
  timeoutMs = HTTP_PROBE_TIMEOUT_MS,
  _redirectsLeft = 3,
  signal?: AbortSignal,
): Promise<{ url: string; title?: string } | null> {
  return probeHttpUrlWithStatus(url, timeoutMs, _redirectsLeft, signal).then(
    (outcome) => outcome.result,
  );
}

const dualFamilyFallbackHosts = new WeakMap<LocalListeningEndpoint, string>();

function probeHostForAddress(address: string | undefined): string | undefined {
  const normalized = address?.trim().toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "0.0.0.0") {
    return "127.0.0.1";
  }
  if (
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized === "::" ||
    normalized === "[::]"
  ) {
    return "[::1]";
  }
  return undefined;
}

function resolveProbeHosts(
  address: string | undefined,
  dualFamilyFallbackHost?: string,
): {
  primary: string;
  fallbackOnRefused?: string;
  fallbackOnMiss?: string;
} {
  const normalized = address?.trim().toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "0.0.0.0") {
    return {
      primary: "127.0.0.1",
      ...(dualFamilyFallbackHost && dualFamilyFallbackHost !== "127.0.0.1"
        ? { fallbackOnMiss: dualFamilyFallbackHost }
        : {}),
    };
  }
  if (normalized === "::1" || normalized === "[::1]") {
    return {
      primary: "[::1]",
      ...(dualFamilyFallbackHost && dualFamilyFallbackHost !== "[::1]"
        ? { fallbackOnMiss: dualFamilyFallbackHost }
        : {}),
    };
  }
  if (normalized === "::" || normalized === "[::]") {
    return {
      primary: "[::1]",
      fallbackOnRefused: "127.0.0.1",
      ...(dualFamilyFallbackHost && dualFamilyFallbackHost !== "[::1]"
        ? { fallbackOnMiss: dualFamilyFallbackHost }
        : {}),
    };
  }
  return { primary: "127.0.0.1", fallbackOnRefused: "[::1]" };
}

async function probeHostHttpAndHttps(
  host: string,
  port: number,
  timeoutMs = HTTP_PROBE_TIMEOUT_MS,
): Promise<ProbeOutcome> {
  const httpController = new AbortController();
  const httpsController = new AbortController();

  const httpPromise = probeHttpUrlWithStatus(
    `http://${host}:${port}/`,
    timeoutMs,
    3,
    httpController.signal,
  );
  const httpsPromise = probeHttpUrlWithStatus(
    `https://${host}:${port}/`,
    timeoutMs,
    3,
    httpsController.signal,
  );

  return new Promise<ProbeOutcome>((resolve) => {
    let settled = false;
    let remaining = 2;
    let allConnRefused = true;

    const onOutcome = (outcome: ProbeOutcome, otherController: AbortController) => {
      if (settled) {
        return;
      }
      if (outcome.result) {
        settled = true;
        otherController.abort();
        resolve(outcome);
        return;
      }
      allConnRefused = allConnRefused && outcome.connRefused;
      remaining -= 1;
      if (remaining === 0) {
        settled = true;
        resolve({ result: null, connRefused: allConnRefused });
      }
    };

    void httpPromise.then((outcome) => onOutcome(outcome, httpsController));
    void httpsPromise.then((outcome) => onOutcome(outcome, httpController));
  });
}

export async function probeLocalHttpPort(
  port: number,
  address?: string,
  timeoutMs = HTTP_PROBE_TIMEOUT_MS,
  fallbackHost?: string,
): Promise<{ url: string; title?: string } | null> {
  const { primary, fallbackOnRefused, fallbackOnMiss } = resolveProbeHosts(address, fallbackHost);
  const primaryOutcome = await probeHostHttpAndHttps(primary, port, timeoutMs);
  if (primaryOutcome.result) {
    return primaryOutcome.result;
  }
  const secondHost = fallbackOnMiss ?? (primaryOutcome.connRefused ? fallbackOnRefused : undefined);
  if (secondHost) {
    const fallbackOutcome = await probeHostHttpAndHttps(secondHost, port, timeoutMs);
    return fallbackOutcome.result;
  }
  return null;
}

export async function filterHttpListeningEndpoints(
  endpoints: readonly LocalListeningEndpoint[],
  onFound?: (item: LocalListeningEndpoint) => void,
): Promise<LocalListeningEndpoint[]> {
  const verified: LocalListeningEndpoint[] = [];
  for (let index = 0; index < endpoints.length; index += HTTP_PROBE_BATCH_SIZE) {
    const batch = endpoints.slice(index, index + HTTP_PROBE_BATCH_SIZE);
    await Promise.all(
      batch.map(async (endpoint) => {
        const result = await probeLocalHttpPort(
          endpoint.port,
          endpoint.address,
          HTTP_PROBE_TIMEOUT_MS,
          dualFamilyFallbackHosts.get(endpoint),
        );
        if (result) {
          const item = { ...endpoint, url: result.url, title: result.title };
          verified.push(item);
          onFound?.(item);
        }
      }),
    );
  }
  return verified.sort((a, b) => a.port - b.port);
}

export function isLocalhostReachableAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (!normalized || normalized === "*" || normalized === "0.0.0.0") {
    return true;
  }
  if (normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1") {
    return true;
  }
  if (normalized === "[::]" || normalized === "::") {
    return true;
  }
  return false;
}

export function mergeLocalListeningEndpoints(
  raw: readonly RawListener[],
): LocalListeningEndpoint[] {
  const byPort = new Map<number, LocalListeningEndpoint>();
  for (const item of raw) {
    if (!Number.isInteger(item.port) || item.port < 1 || item.port > 65_535) {
      continue;
    }
    if (!isLocalhostReachableAddress(item.address)) {
      continue;
    }
    const existing = byPort.get(item.port);
    if (!existing) {
      byPort.set(item.port, {
        port: item.port,
        address: item.address,
        processName: item.processName,
      });
      continue;
    }
    const existingHost = probeHostForAddress(existing.address);
    const itemHost = probeHostForAddress(item.address);
    const existingIsIpv4 = existingHost === "127.0.0.1";
    const itemIsIpv4 = itemHost === "127.0.0.1";
    const nextAddress =
      !existingIsIpv4 && itemIsIpv4 ? item.address : (existing.address ?? item.address);
    const nextProcessName = existing.processName ?? item.processName;
    let target = existing;
    if (nextAddress !== existing.address || nextProcessName !== existing.processName) {
      const priorFallback = dualFamilyFallbackHosts.get(existing);
      target = {
        port: item.port,
        address: nextAddress,
        processName: nextProcessName,
      };
      byPort.set(item.port, target);
      if (priorFallback) {
        dualFamilyFallbackHosts.set(target, priorFallback);
      }
    }
    const chosenHost = probeHostForAddress(target.address);
    if (existingHost && itemHost && existingHost !== itemHost && chosenHost) {
      const alternateHost = chosenHost === existingHost ? itemHost : existingHost;
      dualFamilyFallbackHosts.set(target, alternateHost);
    }
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/** PowerShell: LocalAddress|LocalPort|OwningProcess per line */
export function parseWindowsPowerShellListeners(stdout: string): RawListener[] {
  const results: RawListener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const parts = trimmed.split("|");
    if (parts.length < 2) {
      continue;
    }
    const address = parts[0]?.trim() ?? "";
    const port = Number.parseInt(parts[1]?.trim() ?? "", 10);
    if (!Number.isInteger(port)) {
      continue;
    }
    results.push({ address, port });
  }
  return results;
}

/** Windows netstat -ano: TCP  0.0.0.0:7788  0.0.0.0:0  LISTENING  1234 */
export function parseWindowsNetstat(stdout: string): RawListener[] {
  const results: RawListener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("TCP") || !trimmed.includes("LISTENING")) {
      continue;
    }
    const columns = trimmed.split(/\s+/);
    const local = columns[1];
    if (!local) {
      continue;
    }
    const lastColon = local.lastIndexOf(":");
    if (lastColon <= 0) {
      continue;
    }
    const address = local.slice(0, lastColon).replace(/^\[(.*)\]$/, "$1");
    const port = Number.parseInt(local.slice(lastColon + 1), 10);
    if (!Number.isInteger(port)) {
      continue;
    }
    results.push({ address, port });
  }
  return results;
}

/** Linux ss -tlnH: LISTEN 0 511 127.0.0.1:1420 0.0.0.0:* */
export function parseSsOutput(stdout: string): RawListener[] {
  const results: RawListener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("LISTEN")) {
      continue;
    }
    const columns = trimmed.split(/\s+/);
    const local = columns[3];
    if (!local) {
      continue;
    }
    const parsed = parseHostPortToken(local);
    if (parsed) {
      results.push(parsed);
    }
  }
  return results;
}

/** macOS lsof -nP -iTCP -sTCP:LISTEN: node  1234  yu  21u  IPv4 ... 0t0  TCP 127.0.0.1:3000 (LISTEN) */
export function parseDarwinLsof(stdout: string): RawListener[] {
  const results: RawListener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("COMMAND") || !trimmed.includes("(LISTEN)")) {
      continue;
    }
    const columns = trimmed.split(/\s+/);
    const processName = columns[0]?.replace(/\\x20/g, " ");
    const tcpIndex = columns.indexOf("TCP");
    const local = tcpIndex >= 0 ? columns[tcpIndex + 1] : undefined;
    if (!local) {
      continue;
    }
    const parsed = parseHostPortToken(local);
    if (parsed) {
      const address = local.startsWith("*:") && columns[4] === "IPv6" ? "::" : parsed.address;
      results.push({
        address,
        port: parsed.port,
        ...(processName ? { processName } : {}),
      });
    }
  }
  return results;
}

/** Unix netstat -an: tcp4  0  0  127.0.0.1.1420  *.*  LISTEN */
export function parseUnixNetstat(stdout: string): RawListener[] {
  const results: RawListener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.includes("LISTEN")) {
      continue;
    }
    const columns = trimmed.split(/\s+/);
    const local = columns[3];
    if (!local) {
      continue;
    }
    const dotForm = /^(.+)\.(\d+)$/.exec(local);
    if (dotForm) {
      results.push({
        address: dotForm[1] ?? "",
        port: Number.parseInt(dotForm[2] ?? "", 10),
      });
      continue;
    }
    const parsed = parseHostPortToken(local);
    if (parsed) {
      results.push(parsed);
    }
  }
  return results;
}

function parseHostPortToken(token: string): RawListener | null {
  if (token === "*:*" || token === "*.*") {
    return { address: "0.0.0.0", port: 0 };
  }
  const bracket = /^\[(.+)\]:(\d+)$/.exec(token);
  if (bracket) {
    const port = Number.parseInt(bracket[2] ?? "", 10);
    if (!Number.isInteger(port)) {
      return null;
    }
    return { address: bracket[1] ?? "", port };
  }
  const wildcardPort = /^\*:(\d+)$/.exec(token);
  if (wildcardPort) {
    const port = Number.parseInt(wildcardPort[1] ?? "", 10);
    if (!Number.isInteger(port)) {
      return null;
    }
    return { address: "0.0.0.0", port };
  }
  const hostPort = /^(.+):(\d+)$/.exec(token);
  if (!hostPort) {
    return null;
  }
  const port = Number.parseInt(hostPort[2] ?? "", 10);
  if (!Number.isInteger(port)) {
    return null;
  }
  return { address: hostPort[1] ?? "", port };
}

async function runWithTimeout(
  file: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync(file, [...args], {
    timeout: SCAN_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
}

async function scanWindowsListeners(): Promise<RawListener[]> {
  const psScript =
    'Get-NetTCPConnection -State Listen | ForEach-Object { "$($_.LocalAddress)|$($_.LocalPort)|$($_.OwningProcess)" }';
  try {
    const { stdout } = await runWithTimeout("powershell.exe", ["-NoProfile", "-Command", psScript]);
    const parsed = parseWindowsPowerShellListeners(stdout);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch {
    // fallback below
  }
  try {
    const { stdout } = await runWithTimeout("netstat.exe", ["-ano", "-p", "tcp"]);
    return parseWindowsNetstat(stdout);
  } catch {
    return [];
  }
}

async function scanDarwinListeners(): Promise<RawListener[]> {
  try {
    // On macOS inside Electron, netstat can exit 0 with empty stdout; lsof reliably
    // lists the user's listening TCP sockets and includes the owning command name.
    const { stdout } = await runWithTimeout("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
    const parsed = parseDarwinLsof(stdout);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch {
    // fallback below
  }
  try {
    const { stdout } = await runWithTimeout("netstat", ["-an", "-p", "tcp"]);
    return parseUnixNetstat(stdout);
  } catch {
    return [];
  }
}

async function scanLinuxListeners(): Promise<RawListener[]> {
  try {
    const { stdout } = await runWithTimeout("ss", ["-tlnH"]);
    const parsed = parseSsOutput(stdout);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch {
    // fallback below
  }
  try {
    const { stdout } = await runWithTimeout("netstat", ["-tln"]);
    const ssParsed = parseSsOutput(stdout);
    if (ssParsed.length > 0) {
      return ssParsed;
    }
    return parseUnixNetstat(stdout);
  } catch {
    return [];
  }
}

export interface LocalListenersScanner {
  list(): Promise<LocalListeningEndpoint[]>;
  scan(onFound?: (item: LocalListeningEndpoint) => void): Promise<LocalListeningEndpoint[]>;
}

export function createLocalListenersScanner(options?: {
  warmUp?: boolean;
  log?: (message: string) => void;
  scanRawListeners?: () => Promise<RawListener[]>;
}): LocalListenersScanner {
  let cachedEndpoints: LocalListeningEndpoint[] | null = null;
  let scanningPromise: Promise<LocalListeningEndpoint[]> | null = null;
  const inFlightSubscribers = new Set<(item: LocalListeningEndpoint) => void>();
  let inFlightFound: LocalListeningEndpoint[] = [];

  function notifySubscriber(
    subscriber: (item: LocalListeningEndpoint) => void,
    item: LocalListeningEndpoint,
  ): void {
    try {
      subscriber(item);
    } catch {
      // Isolate individual listener errors from the shared scan.
    }
  }

  async function scan(
    onFound?: (item: LocalListeningEndpoint) => void,
  ): Promise<LocalListeningEndpoint[]> {
    if (scanningPromise) {
      if (onFound) {
        for (const item of inFlightFound) {
          notifySubscriber(onFound, item);
        }
        inFlightSubscribers.add(onFound);
      }
      return scanningPromise;
    }
    inFlightFound = [];
    inFlightSubscribers.clear();
    if (onFound) {
      inFlightSubscribers.add(onFound);
    }
    const pending = (async () => {
      try {
        let raw: RawListener[] = [];
        if (options?.scanRawListeners) {
          raw = await options.scanRawListeners();
        } else if (process.platform === "win32") {
          raw = await scanWindowsListeners();
        } else if (process.platform === "darwin") {
          raw = await scanDarwinListeners();
        } else {
          raw = await scanLinuxListeners();
        }
        const merged = mergeLocalListeningEndpoints(raw.filter((item) => item.port > 0));
        const result = await filterHttpListeningEndpoints(merged, (item) => {
          inFlightFound.push(item);
          for (const subscriber of inFlightSubscribers) {
            notifySubscriber(subscriber, item);
          }
        });
        cachedEndpoints = result;
        return result;
      } catch (error) {
        options?.log?.(
          `Local listeners scan failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return cachedEndpoints ?? [];
      }
    })();
    scanningPromise = pending;
    try {
      return await pending;
    } finally {
      if (scanningPromise === pending) {
        inFlightSubscribers.clear();
        inFlightFound = [];
        scanningPromise = null;
      }
    }
  }

  async function list(): Promise<LocalListeningEndpoint[]> {
    if (cachedEndpoints !== null) {
      return cachedEndpoints;
    }
    if (scanningPromise) {
      return scanningPromise;
    }
    return scan();
  }

  if (options?.warmUp === true) {
    void scan();
  }

  return { list, scan };
}
