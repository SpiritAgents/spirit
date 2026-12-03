import assert from "node:assert/strict";
import { test } from "vitest";

import { grantedAccessKeysFromResult, parseMcpToolAccessMeta } from "./access.js";

test("parses spirit/access declarations and ignores malformed ones", () => {
  assert.deepEqual(
    parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", argument: "tabId" } }),
    { scope: "tab", argument: "tabId", paths: [] },
  );
  assert.deepEqual(parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", creates: true } }), {
    scope: "tab",
    creates: true,
    paths: [],
  });
  // A scope needs exactly one of argument / creates.
  assert.equal(
    parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", argument: "x", creates: true } }),
    undefined,
  );
  assert.deepEqual(
    parseMcpToolAccessMeta({
      "spirit/access": { paths: [{ argument: "paths", access: "read" }, { argument: "x" }] },
    }),
    { paths: [{ argument: "paths", access: "read" }] },
  );
  assert.equal(parseMcpToolAccessMeta({ other: true }), undefined);
  assert.deepEqual(
    grantedAccessKeysFromResult({ _meta: { "spirit/access": { granted: ["a", 3, ""] } } }),
    ["a"],
  );
});
