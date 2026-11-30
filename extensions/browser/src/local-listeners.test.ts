import assert from "node:assert/strict";
import { test } from "vitest";
import {
  extractHtmlTitle,
  isHtmlContentType,
  isLikelyWebPage,
  mergeLocalListeningEndpoints,
  parseDarwinLsof,
  parseSsOutput,
  parseUnixNetstat,
  parseWindowsNetstat,
  parseWindowsPowerShellListeners,
} from "./local-listeners.js";

test("parses cross-platform listener command outputs", () => {
  assert.deepEqual(
    parseDarwinLsof(
      "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n" +
        "node 1234 yu 21u IPv4 0x1 0t0 TCP 127.0.0.1:3000 (LISTEN)\n" +
        "Code\\x20H 5678 yu 22u IPv6 0x2 0t0 TCP [::1]:5173 (LISTEN)\n" +
        "rapportd 649 yu 11u IPv4 0x3 0t0 TCP *:64725 (LISTEN)\n",
    ),
    [
      { address: "127.0.0.1", port: 3000, processName: "node" },
      { address: "::1", port: 5173, processName: "Code H" },
      { address: "0.0.0.0", port: 64725, processName: "rapportd" },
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
    { address: "127.0.0.1", port: 5173 },
    { address: "0.0.0.0", port: 3000, processName: "node" },
  ]);
  assert.deepEqual(
    merged.map((item) => item.port),
    [3000, 5173],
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
