import assert from "node:assert/strict";
import { test } from "vitest";

import { McpConfigError } from "../mcp/errors.js";
import {
  formatMcpResourceFetchResultJson,
  parseFetchMcpResourceArguments,
} from "./fetch-mcp-resource.js";

test("parseFetchMcpResourceArguments parses server and uri", () => {
  const parsed = parseFetchMcpResourceArguments(
    JSON.stringify({ server: "docs", uri: "mcp://readme" }),
  );
  assert.deepEqual(parsed, { server: "docs", uri: "mcp://readme" });
});

test("parseFetchMcpResourceArguments rejects missing uri", () => {
  assert.throws(
    () => parseFetchMcpResourceArguments(JSON.stringify({ server: "docs" })),
    McpConfigError,
  );
});

test("formatMcpResourceFetchResultJson returns single-segment mimeType and text", () => {
  const result = formatMcpResourceFetchResultJson({
    contents: [{ mimeType: "text/plain", text: "hello" }],
  });
  assert.deepEqual(JSON.parse(result), {
    mimeType: "text/plain",
    text: "hello",
  });
});

test("formatMcpResourceFetchResultJson returns contents array for multiple segments", () => {
  const result = formatMcpResourceFetchResultJson({
    contents: [
      { mimeType: "application/json", text: '{"a":1}' },
      { mimeType: "image/png", blob: "abc" },
    ],
  });
  assert.deepEqual(JSON.parse(result), {
    contents: [
      { mimeType: "application/json", text: '{"a":1}' },
      { mimeType: "image/png", blobOmitted: true, blobLength: 3 },
    ],
  });
});

test("omitted binary resources count code points even for malformed base64", () => {
  const result = formatMcpResourceFetchResultJson({
    contents: [{ blob: "" }, { blob: "A🧰🧰\ud800" }, { blob: "YQ==" }],
  });
  assert.deepEqual(JSON.parse(result), {
    contents: [
      { blobOmitted: true, blobLength: 0 },
      { blobOmitted: true, blobLength: 4 },
      { blobOmitted: true, blobLength: 4 },
    ],
  });
});

test("formatMcpResourceFetchResultJson rejects empty contents", () => {
  assert.throws(() => formatMcpResourceFetchResultJson({ contents: [] }), McpConfigError);
});
