import assert from "node:assert/strict";
import { test } from "vitest";

import { buildSpiritSessionCallMeta, SPIRIT_SESSION_KEY } from "./session.js";

test("buildSpiritSessionCallMeta only emits _meta['spirit/session'] for authorized extension-transport servers", () => {
  const extensionServer = {
    transport: { type: "extension" as const, extensionId: "built-in/spirit", server: "spirit" },
  };
  const stdioServer = {
    transport: {
      type: "stdio" as const,
      command: "node",
      args: [],
      env: {},
      stderr: "pipe" as const,
    },
  };
  const httpServer = {
    transport: { type: "http" as const, url: "http://127.0.0.1:9999/mcp", headers: {} },
  };
  const session = { sessionId: "  sess-42  ", sessionKind: "default" };
  const authorizedOwnership = {
    extensionId: "built-in/spirit",
    viewIds: [],
    sessionContext: true,
  };

  assert.deepEqual(buildSpiritSessionCallMeta(extensionServer, authorizedOwnership, session), {
    [SPIRIT_SESSION_KEY]: { sessionId: "sess-42", sessionKind: "default" },
  });

  // Missing sessionContext capability -> never emitted.
  assert.equal(
    buildSpiritSessionCallMeta(
      extensionServer,
      { extensionId: "built-in/browser", viewIds: [] },
      session,
    ),
    undefined,
  );
  // Missing ownership (e.g. overlaid by workspace mcp.json) -> never emitted.
  assert.equal(buildSpiritSessionCallMeta(extensionServer, undefined, session), undefined);
  // Non-extension transports -> never emitted even if ownership had sessionContext.
  assert.equal(buildSpiritSessionCallMeta(stdioServer, authorizedOwnership, session), undefined);
  assert.equal(buildSpiritSessionCallMeta(httpServer, authorizedOwnership, session), undefined);
  // Missing/blank active session -> never emitted.
  assert.equal(
    buildSpiritSessionCallMeta(extensionServer, authorizedOwnership, undefined),
    undefined,
  );
  assert.equal(
    buildSpiritSessionCallMeta(extensionServer, authorizedOwnership, {
      sessionId: "   ",
      sessionKind: "default",
    }),
    undefined,
  );
});
