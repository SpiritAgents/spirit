import assert from "node:assert/strict";
import http from "node:http";
import { test } from "vitest";
import {
  createLocalListenersScanner,
  extractHtmlTitle,
  isHtmlContentType,
  isLikelyWebPage,
  mergeLocalListeningEndpoints,
  parseDarwinLsof,
  parseSsOutput,
  parseUnixNetstat,
  parseWindowsNetstat,
  parseWindowsPowerShellListeners,
  probeHttpUrl,
} from "./local-listeners.js";

test("parses cross-platform listener command outputs", () => {
  assert.deepEqual(
    parseDarwinLsof(
      "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n" +
        "node 1234 yu 21u IPv4 0x1 0t0 TCP 127.0.0.1:3000 (LISTEN)\n" +
        "Code\\x20H 5678 yu 22u IPv6 0x2 0t0 TCP [::1]:5173 (LISTEN)\n" +
        "rapportd 649 yu 11u IPv4 0x3 0t0 TCP *:64725 (LISTEN)\n" +
        "vite 900 yu 12u IPv6 0x4 0t0 TCP *:4173 (LISTEN)\n",
    ),
    [
      { address: "127.0.0.1", port: 3000, processName: "node" },
      { address: "::1", port: 5173, processName: "Code H" },
      { address: "0.0.0.0", port: 64725, processName: "rapportd" },
      { address: "::", port: 4173, processName: "vite" },
    ],
  );
  assert.deepEqual(parseWindowsPowerShellListeners("127.0.0.1|3000|1234\n::|5173|5678\n"), [
    { address: "127.0.0.1", port: 3000 },
    { address: "::", port: 5173 },
  ]);
  assert.deepEqual(
    parseWindowsNetstat("  TCP    0.0.0.0:7788    0.0.0.0:0    LISTENING    1234\n"),
    [{ address: "0.0.0.0", port: 7788 }],
  );
  assert.deepEqual(
    parseSsOutput("LISTEN 0 511 127.0.0.1:1420 0.0.0.0:*\nLISTEN 0 511 [::1]:8080 [::]:*\n"),
    [
      { address: "127.0.0.1", port: 1420 },
      { address: "::1", port: 8080 },
    ],
  );
  assert.deepEqual(parseUnixNetstat("tcp4  0  0  127.0.0.1.3000  *.*  LISTEN\n"), [
    { address: "127.0.0.1", port: 3000 },
  ]);
});

test("merges localhost-reachable listeners and extracts HTML titles", () => {
  const merged = mergeLocalListeningEndpoints([
    { address: "192.168.1.5", port: 9999 },
    { address: "::1", port: 5173 },
    { address: "127.0.0.1", port: 5173 },
    { address: "0.0.0.0", port: 3000, processName: "node" },
  ]);
  assert.deepEqual(
    merged.map((item) => ({ port: item.port, address: item.address })),
    [
      { port: 3000, address: "0.0.0.0" },
      { port: 5173, address: "127.0.0.1" },
    ],
  );
  assert.equal(isHtmlContentType("text/html; charset=utf-8"), true);
  assert.equal(isHtmlContentType("application/json"), false);
  assert.equal(
    extractHtmlTitle("<html><head><title>App &amp; Dev</title></head></html>"),
    "App & Dev",
  );
  assert.equal(isLikelyWebPage("text/plain", "<title>Hello</title>"), true);
  assert.equal(isLikelyWebPage("application/json", '{"ok":true}'), false);
});

async function withLoopbackServer(
  handler: http.RequestListener,
  run: (url: string, port: number) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  try {
    await run(`http://127.0.0.1:${addr.port}/`, addr.port);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("probeHttpUrl aborts immediately on non-HTML streams and after </title>", async () => {
  // SSE stream with continuous heartbeats would hang forever without early header abort.
  await withLoopbackServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: hello\n\n");
      const timer = setInterval(() => {
        if (!res.destroyed) res.write("data: ping\n\n");
      }, 20);
      res.on("close", () => clearInterval(timer));
    },
    async (url) => {
      const start = Date.now();
      const result = await probeHttpUrl(url, 1_500);
      assert.equal(result, null);
      assert.ok(Date.now() - start < 400, "SSE probe should abort immediately on headers");
    },
  );

  // Streaming HTML that never finishes should still resolve immediately once </title> arrives.
  await withLoopbackServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.write("<!doctype html><html><head><title>Streamed Title</title></head><body>");
    },
    async (url) => {
      const start = Date.now();
      const result = await probeHttpUrl(url, 1_500);
      assert.deepEqual(result, { url, title: "Streamed Title" });
      assert.ok(Date.now() - start < 400, "HTML probe should abort immediately after </title>");
    },
  );

  // text/plain with a <title> tag remains discoverable via isLikelyWebPage fallback.
  await withLoopbackServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("<title>Plain Fallback</title>");
    },
    async (url) => {
      const result = await probeHttpUrl(url, 1_500);
      assert.deepEqual(result, { url, title: "Plain Fallback" });
    },
  );
});

test("createLocalListenersScanner recovers after a synchronous scanRawListeners throw", async () => {
  let attempts = 0;
  const scanner = createLocalListenersScanner({
    scanRawListeners: () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("sync boom");
      }
      return Promise.resolve([]);
    },
  });
  assert.deepEqual(await scanner.scan(), []);
  assert.deepEqual(await scanner.scan(), []);
  assert.equal(attempts, 2, "scanningPromise must not stay wedged after sync throw");
});

test("createLocalListenersScanner is lazy by default and coalesces overlapping scans", async () => {
  await withLoopbackServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><head><title>Coalesced</title></head></html>");
    },
    async (_url, port) => {
      let rawScanCalls = 0;
      let releaseScan!: () => void;
      const scanGate = new Promise<void>((resolve) => {
        releaseScan = resolve;
      });
      const scanner = createLocalListenersScanner({
        scanRawListeners: async () => {
          rawScanCalls += 1;
          await scanGate;
          return [{ address: "127.0.0.1", port, processName: "node" }];
        },
      });

      assert.equal(rawScanCalls, 0, "scanner should not run on construction by default");

      const foundA: number[] = [];
      const foundB: number[] = [];
      const first = scanner.scan((item) => foundA.push(item.port));
      const second = scanner.scan((item) => foundB.push(item.port));
      releaseScan();

      const [resA, resB] = await Promise.all([first, second]);
      assert.equal(rawScanCalls, 1, "overlapping scan() calls must share one in-flight scan");
      assert.deepEqual(resA, resB);
      assert.deepEqual(foundA, [port]);
      assert.deepEqual(foundB, [port]);
    },
  );
});
