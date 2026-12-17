import { expect, it } from "vitest";

import { readSpiritSessionContext } from "./mcp.js";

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
