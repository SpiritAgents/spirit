import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import {
  serializeCapabilityTogglesForRust,
  serializeManagedServerForRust,
  serializeManagedServersForRust,
  serializeTransportConfigForRust,
} from "./rust-wire.js";

describe("rust-wire", () => {
  it("serializes stdio and http transports matching Rust CLI wire format", () => {
    expect(
      serializeTransportConfigForRust({
        type: "stdio",
        command: "node",
        args: ["server.mjs"],
        env: { TOKEN: "${env:TOKEN}" },
        cwd: "./mcp",
        timeoutMs: 15_000,
      }),
    ).toEqual({
      type: "stdio",
      command: "node",
      args: ["server.mjs"],
      env: { TOKEN: "${env:TOKEN}" },
      cwd: "./mcp",
      timeout_ms: 15_000,
    });

    expect(
      serializeTransportConfigForRust({
        type: "http",
        url: "http://127.0.0.1:8080/mcp",
        headers: { Authorization: "Bearer test" },
        timeoutMs: 5_000,
      }),
    ).toEqual({
      type: "http",
      url: "http://127.0.0.1:8080/mcp",
      headers: { Authorization: "Bearer test" },
      timeout_ms: 5_000,
    });
  });

  it("omits extension transport because apps/cli/src/mcp.rs only supports stdio and http", () => {
    assert.equal(
      serializeTransportConfigForRust({
        type: "extension",
        extensionId: "built-in/sample",
        server: "sample",
        timeoutMs: 10_000,
      }),
      undefined,
    );

    assert.equal(
      serializeManagedServerForRust(
        "sample",
        {
          transport: {
            type: "extension",
            extensionId: "built-in/sample",
            server: "sample",
          },
        },
        undefined,
        "user",
      ),
      undefined,
    );
  });

  it("defaults capabilities, state, and displayName and filters non-user/workspace scopes", () => {
    expect(serializeCapabilityTogglesForRust(undefined)).toEqual({
      tools: true,
      resources: true,
      prompts: true,
    });

    const servers = serializeManagedServersForRust(
      {
        docs: {
          displayName: "  Docs Server ",
          enabled: false,
          capabilities: { prompts: false },
          transport: { type: "http", url: "http://127.0.0.1:9000/mcp" },
        },
        extraOnly: {
          transport: { type: "stdio", command: "node" },
        },
        ext: {
          transport: { type: "extension", extensionId: "ext/a", server: "ext" },
        },
      },
      {},
      {
        docs: "workspace",
        ext: "user",
      },
    );

    expect(servers).toEqual([
      {
        name: "docs",
        displayName: "Docs Server",
        enabled: false,
        capabilities: { tools: true, resources: true, prompts: false },
        transport: { type: "http", url: "http://127.0.0.1:9000/mcp" },
        state: "disabled",
        scope: "workspace",
      },
    ]);
  });
});
