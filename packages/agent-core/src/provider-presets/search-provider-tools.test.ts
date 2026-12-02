import assert from "node:assert/strict";
import { test } from "vitest";

import type { JsonObject } from "../ports.js";
import { executeProviderToolCall } from "../provider-tools/execute.js";
import { isOpenAiFunctionToolEntry } from "../provider-tools/types.js";
import { validateProviderToolArguments } from "../provider-tools/validate.js";
import { materializeProviderPreset } from "./materialize.js";

const MOONSHOT_BASE_URL = "https://moonshot.test/v1";

const MOONSHOT_SEARCH_PAYLOAD = {
  search_results: [
    {
      authority: "high",
      date: "2026-10-24",
      icon: "https://assets.example/favicon.ico",
      mime: "text/html",
      site_name: "Example",
      snippet: "A complete search snippet.",
      title: "Example result",
      url: "https://example.com/result",
      chunks: [{ text: "The full chunk text.", score: 0.98 }],
    },
  ],
  future_metadata: { opaque: ["preserved", 42] },
};
const MOONSHOT_RAW_RESULT = JSON.stringify(MOONSHOT_SEARCH_PAYLOAD);

interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
}

function searchToolEntry(presetId: string, apiBaseOverride: string) {
  const group = materializeProviderPreset({ presetId, apiBaseOverride }).providerTools?.[0];
  const tool = group?.tools?.[0];
  assert.ok(group?.execute && tool && isOpenAiFunctionToolEntry(tool));
  const parameters = tool.function.parameters;
  assert.ok(parameters);
  return { execute: group.execute, parameters };
}

function moonshotParameters(): JsonObject {
  return searchToolEntry("moonshot-ai", MOONSHOT_BASE_URL).parameters;
}

function deepseekParameters(): JsonObject {
  return searchToolEntry("deepseek", DEEPSEEK_BASE_URL).parameters;
}

/** Runs a sandbox \`tools.web_search\` call the way the host executes it, capturing the endpoint request. */
async function runProviderSearch(options: {
  presetId: string;
  apiBase: string;
  arguments: JsonObject;
  searchPayload: JsonObject;
}) {
  const { execute, parameters } = searchToolEntry(options.presetId, options.apiBase);
  const requests: CapturedRequest[] = [];
  const result = await executeProviderToolCall(
    execute,
    { toolName: "web_search", argumentsJson: JSON.stringify(options.arguments), parameters },
    {
      apiBase: options.apiBase,
      apiKey: "test-key",
      fetchImpl: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requests.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return new Response(JSON.stringify(options.searchPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  return { requests, result };
}

const DEEPSEEK_BASE_URL = "https://deepseek.test/v1";
const DEEPSEEK_SEARCH_PAYLOAD = {
  results: [
    {
      summary: "A complete result summary.",
      rerank_score: 2.5,
      authority: 4,
      site_icon: "https://assets.example/favicon.ico",
      date: "2026-10-24T12:34:56Z",
      title: "Example result",
      url: "https://example.com/result",
      snippet: "A complete search snippet.",
      content: "The full page content.",
      site_name: "Example",
      future_result_field: { preserved: true },
    },
  ],
  future_metadata: { opaque: ["preserved", 42] },
};
const DEEPSEEK_RAW_RESULT = JSON.stringify(DEEPSEEK_SEARCH_PAYLOAD);

const runMoonshotSearch = (args: JsonObject) =>
  runProviderSearch({
    presetId: "moonshot-ai",
    apiBase: MOONSHOT_BASE_URL,
    arguments: args,
    searchPayload: MOONSHOT_SEARCH_PAYLOAD,
  });

const runDeepSeekSearch = (args: JsonObject) =>
  runProviderSearch({
    presetId: "deepseek",
    apiBase: DEEPSEEK_BASE_URL,
    arguments: args,
    searchPayload: DEEPSEEK_SEARCH_PAYLOAD,
  });

test("Moonshot Pro search preserves argument types and returns the complete response", async () => {
  const { requests, result } = await runMoonshotSearch({
    query: "Spirit standalone search",
    max_results: 7,
    sites: ["example.com", "docs.example.org"],
    time_window: { start: "2026-01", end: "2026-10-25" },
  });

  assert.deepEqual(
    requests.map(({ url }) => url),
    [`${MOONSHOT_BASE_URL}/tools/search_pro`],
  );
  assert.deepEqual(requests[0]?.body, {
    text_query: "Spirit standalone search",
    limit: 7,
    sites: ["example.com", "docs.example.org"],
    time_window: { start: "2026-01", end: "2026-10-25" },
  });
  assert.equal(Number.isInteger(requests[0]?.body.limit), true);
  assert.deepEqual(result, { kind: "succeeded", content: MOONSHOT_RAW_RESULT });
});

test("Moonshot Pro search omits every optional field when only query is provided", async () => {
  const { requests, result } = await runMoonshotSearch({ query: "Spirit" });

  assert.deepEqual(requests[0]?.body, { text_query: "Spirit" });
  assert.equal(result.kind, "succeeded");
});

test("Moonshot Pro search schema enforces required arguments, bounds, and unknown keys", () => {
  const parameters = moonshotParameters();
  const validate = (argumentsJson: JsonObject) =>
    validateProviderToolArguments("web_search", JSON.stringify(argumentsJson), parameters);

  assert.match(validate({}) ?? "", /missing required argument "query"/);
  assert.equal(validate({ query: "q", max_results: 1 }), undefined);
  assert.equal(validate({ query: "q", max_results: 20 }), undefined);
  assert.match(validate({ query: "q", max_results: 0 }) ?? "", /must be >= 1/);
  assert.match(validate({ query: "q", max_results: 21 }) ?? "", /must be <= 20/);
  assert.match(validate({ query: "q", extra: true }) ?? "", /unknown argument "extra"/);
});

test("Moonshot Pro search rejects timeout_seconds without calling the search endpoint", async () => {
  const { requests, result } = await runMoonshotSearch({ query: "Spirit", timeout_seconds: 5 });

  assert.equal(requests.length, 0);
  assert.equal(result.kind, "failed");
  assert.match(result.kind === "failed" ? result.error : "", /unknown argument "timeout_seconds"/);
});

test("DeepSeek search preserves false and returns the complete response", async () => {
  const { requests, result } = await runDeepSeekSearch({
    query: "Spirit standalone search",
    max_results: 12,
    ori_question: "How does Spirit execute provider search?",
    localization: "203.0.113.10",
    need_content: false,
  });

  assert.deepEqual(
    requests.map(({ url }) => url),
    [`${DEEPSEEK_BASE_URL}/tools/search`],
  );
  assert.deepEqual(requests[0]?.body, {
    query: "Spirit standalone search",
    count: 12,
    ori_question: "How does Spirit execute provider search?",
    localization: "203.0.113.10",
    need_content: false,
  });
  assert.equal(typeof requests[0]?.body.need_content, "boolean");
  assert.deepEqual(result, { kind: "succeeded", content: DEEPSEEK_RAW_RESULT });
});

test("DeepSeek search omits every optional field when only query is provided", async () => {
  const { requests, result } = await runDeepSeekSearch({ query: "Spirit" });

  assert.deepEqual(requests[0]?.body, { query: "Spirit" });
  assert.equal(result.kind, "succeeded");
});

test("DeepSeek search schema enforces required arguments, bounds, and unknown keys", () => {
  const parameters = deepseekParameters();
  const validate = (argumentsJson: JsonObject) =>
    validateProviderToolArguments("web_search", JSON.stringify(argumentsJson), parameters);

  assert.match(validate({}) ?? "", /missing required argument "query"/);
  assert.equal(validate({ query: "q", max_results: 1 }), undefined);
  assert.equal(validate({ query: "q", max_results: 50, need_content: false }), undefined);
  assert.match(validate({ query: "q", max_results: 0 }) ?? "", /must be >= 1/);
  assert.match(validate({ query: "q", max_results: 51 }) ?? "", /must be <= 50/);
  assert.match(validate({ query: "q", extra: true }) ?? "", /unknown argument "extra"/);
});
