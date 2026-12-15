import assert from "node:assert/strict";
import { test } from "vitest";

import { grantedAccessKeysFromResult, parseMcpToolAccessMeta } from "./access.js";

test("parses spirit/access v2 declarations and ignores malformed ones", () => {
  assert.deepEqual(
    parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", argument: "tabId" } }),
    { grant: { kind: "resource", scope: "tab", argument: "tabId" }, paths: [] },
  );
  assert.deepEqual(parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", creates: true } }), {
    grant: { kind: "create", scope: "tab" },
    paths: [],
  });
  assert.deepEqual(parseMcpToolAccessMeta({ "spirit/access": { perCall: true } }), {
    grant: { kind: "per-call" },
    paths: [],
  });
  // A scope needs exactly one of argument / creates, and perCall cannot mix with scope.
  assert.equal(
    parseMcpToolAccessMeta({ "spirit/access": { scope: "tab", argument: "x", creates: true } }),
    undefined,
  );
  assert.equal(parseMcpToolAccessMeta({ "spirit/access": { scope: "tab" } }), undefined);
  assert.equal(
    parseMcpToolAccessMeta({ "spirit/access": { perCall: true, scope: "tab", argument: "x" } }),
    undefined,
  );
  assert.equal(
    parseMcpToolAccessMeta({ "spirit/access": { perCall: true, creates: true } }),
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
