import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { buildMcpAppSandboxOuterCsp, buildMcpAppSandboxProxyHtml } from "./sandbox.js";

describe("MCP Apps sandbox proxy and CSP builder", () => {
  it("generates outer CSP and sandbox proxy HTML that never grants allow-same-origin", () => {
    const outerCsp = buildMcpAppSandboxOuterCsp([
      "http://127.0.0.1:7788",
      "http://localhost:7788",
      "http://[::1]:7788",
    ]);
    assert.ok(
      outerCsp.includes(
        "frame-ancestors http://127.0.0.1:7788 http://localhost:7788 http://[::1]:7788",
      ),
    );
    assert.ok(outerCsp.includes("object-src 'none'"));
    assert.ok(outerCsp.includes("form-action 'none'"));
    // Outer CSP must not clamp inner srcdoc directives (inherited via CSP3), so per-resource
    // connectDomains/resourceDomains/blob scripts in the inner <meta> CSP remain effective.
    assert.ok(!outerCsp.includes("connect-src 'none'"));
    assert.ok(!outerCsp.includes("default-src 'none'"));

    const html = buildMcpAppSandboxProxyHtml({ allowedParentOrigins: ["http://127.0.0.1:7788"] });
    assert.ok(html.includes("ui/notifications/sandbox-proxy-ready"));
    assert.ok(html.includes("ui/notifications/sandbox-resource-ready"));
    assert.ok(html.includes('["http://127.0.0.1:7788"]'));
    assert.ok(html.includes('new Set(["allow-scripts", "allow-forms"])'));
    assert.ok(!html.includes('"allow-same-origin"'));
    assert.ok(html.includes("new DOMParser().parseFromString"));
    assert.ok(html.includes("applyOuterFrameSrcCsp"));
    assert.ok(html.includes('frame.addEventListener("load"'));
    assert.ok(!html.includes("if (!ALLOWED_PARENT_ORIGINS.length)"));

    assert.ok(buildMcpAppSandboxOuterCsp([]).includes("frame-ancestors 'none'"));
    assert.ok(buildMcpAppSandboxOuterCsp(["file:"]).includes("frame-ancestors file:"));
  });
});
