import assert from "node:assert/strict";
import { product } from "@spiritagent/product";
import { test } from "vitest";

import {
  configureLlmClientVersion,
  getLlmDispatcherConstructionsForTests,
  getLlmFetch,
  mergeLlmFetchInit,
  setLlmFetchTransportOverrideForTests,
} from "./llm-fetch.js";

test("mergeLlmFetchInit overwrites User-Agent without mutating source Headers", () => {
  configureLlmClientVersion("3.4.5");
  const source = new Headers({
    "Content-Type": "application/json",
    "User-Agent": "other-client/1.0",
  });
  const merged = mergeLlmFetchInit({ headers: source });
  assert.equal(source.get("User-Agent"), "other-client/1.0");
  assert.equal((merged.headers as Headers).get("Content-Type"), "application/json");
  assert.equal(
    (merged.headers as Headers).get("User-Agent"),
    `${encodeURIComponent(product.name)}/3.4.5`,
  );
});

test("outbound fetches construct the HTTP/1.1 standard dispatcher and forward abort signals", async () => {
  const standardBefore = getLlmDispatcherConstructionsForTests().filter(
    (entry) => entry.kind === "standard",
  ).length;
  configureLlmClientVersion("7.7.7");
  let capturedInit: RequestInit | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedInit = init;
    return new Response("ok");
  });

  const controller = new AbortController();
  try {
    const response = await getLlmFetch()("https://example.com/v1/chat/completions", {
      method: "POST",
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.equal(capturedInit?.signal, controller.signal);
    assert.ok(capturedInit?.headers instanceof Headers);
    assert.equal(
      (capturedInit.headers as Headers).get("User-Agent"),
      `${encodeURIComponent(product.name)}/7.7.7`,
    );
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }

  const standard = getLlmDispatcherConstructionsForTests()
    .filter((entry) => entry.kind === "standard")
    .at(-1);
  assert.ok(standard);
  assert.equal(standard.options.allowH2, false);
  assert.equal(standard.options.pipelining, 0);
  assert.ok(
    getLlmDispatcherConstructionsForTests().filter((entry) => entry.kind === "standard").length >=
      standardBefore,
  );
});
