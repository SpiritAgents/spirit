import { describe, expect, it } from "vitest";

import {
  readSpiritSessionContext,
  SPIRIT_ACCESS_KEY,
  SPIRIT_ACCESS_RESOLVE_METHOD,
  SPIRIT_SESSION_KEY,
} from "./mcp.js";

describe("extension-sdk MCP helpers", () => {
  it("exports canonical MCP protocol keys", () => {
    expect(SPIRIT_SESSION_KEY).toBe("spirit/session");
    expect(SPIRIT_ACCESS_KEY).toBe("spirit/access");
    expect(SPIRIT_ACCESS_RESOLVE_METHOD).toBe("spirit/access/resolve");
  });

  it("reads valid caller session context from _meta and rejects malformed values", () => {
    expect(
      readSpiritSessionContext({
        "spirit/session": { sessionId: "  sess-1  ", sessionKind: "default" },
      }),
    ).toEqual({
      sessionId: "sess-1",
      sessionKind: "default",
    });

    expect(
      readSpiritSessionContext({
        "spirit/session": { sessionId: "sub-2", sessionKind: "subagent" },
      }),
    ).toEqual({
      sessionId: "sub-2",
      sessionKind: "subagent",
    });

    expect(readSpiritSessionContext(undefined)).toBeUndefined();
    expect(readSpiritSessionContext(null)).toBeUndefined();
    expect(readSpiritSessionContext({})).toBeUndefined();
    expect(
      readSpiritSessionContext({ "spirit/session": { sessionId: "   ", sessionKind: "default" } }),
    ).toBeUndefined();
    expect(
      readSpiritSessionContext({
        "spirit/session": { sessionId: "sess-1", sessionKind: "unknown" },
      }),
    ).toBeUndefined();
  });
});
