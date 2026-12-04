import assert from "node:assert/strict";
import { product } from "@spiritagent/product";
import { test } from "vitest";

import {
  buildSpiritUserAgent,
  configureLlmClientVersion,
  getLlmClientVersion,
  getLlmDispatcherConstructionsForTests,
  getLlmFetch,
  mergeLlmFetchInit,
  setLlmFetchTransportOverrideForTests,
} from "./llm-fetch.js";

test("buildSpiritUserAgent formats product and version", () => {
  assert.equal(buildSpiritUserAgent("1.2.3"), `${encodeURIComponent(product.name)}/1.2.3`);
  assert.equal(buildSpiritUserAgent(" 0.1.0 "), `${encodeURIComponent(product.name)}/0.1.0`);
});

test("configureLlmClientVersion updates getLlmClientVersion and ignores empty strings", () => {
  configureLlmClientVersion("2.0.0");
  assert.equal(getLlmClientVersion(), "2.0.0");
  configureLlmClientVersion("   ");
  assert.equal(getLlmClientVersion(), "2.0.0");
  configureLlmClientVersion("0.1.0");
});

test("mergeLlmFetchInit sets User-Agent from record headers", () => {
  configureLlmClientVersion("1.0.0");
  const merged = mergeLlmFetchInit({
    method: "POST",
    headers: {
      Authorization: "Bearer token",
    },
  });
  assert.equal(merged.method, "POST");
  assert.ok(merged.headers instanceof Headers);
  assert.equal((merged.headers as Headers).get("Authorization"), "Bearer token");
  assert.equal(
    (merged.headers as Headers).get("User-Agent"),
    `${encodeURIComponent(product.name)}/1.0.0`,
  );
});

test("mergeLlmFetchInit sets User-Agent from Headers instance without mutating source", () => {
  configureLlmClientVersion("3.4.5");
  const source = new Headers({ "Content-Type": "application/json" });
  const merged = mergeLlmFetchInit({ headers: source });
  assert.equal(source.get("User-Agent"), null);
  assert.equal((merged.headers as Headers).get("Content-Type"), "application/json");
  assert.equal(
    (merged.headers as Headers).get("User-Agent"),
    `${encodeURIComponent(product.name)}/3.4.5`,
  );
});

test("mergeLlmFetchInit overwrites existing User-Agent", () => {
  configureLlmClientVersion("9.9.9");
  const merged = mergeLlmFetchInit({
    headers: {
      "User-Agent": "other-client/1.0",
    },
  });
  assert.equal(
    (merged.headers as Headers).get("User-Agent"),
    `${encodeURIComponent(product.name)}/9.9.9`,
  );
});

test("getLlmFetch applies Spirit User-Agent on outbound calls", async () => {
  configureLlmClientVersion("4.5.6");
  let capturedInit: RequestInit | undefined;
  setLlmFetchTransportOverrideForTests(async (_input, init) => {
    capturedInit = init;
    return new Response("ok");
  });
  try {
    await getLlmFetch()("https://example.com/v1/chat/completions", { method: "POST" });
    assert.ok(capturedInit?.headers instanceof Headers);
    assert.equal(
      (capturedInit.headers as Headers).get("User-Agent"),
      `${encodeURIComponent(product.name)}/4.5.6`,
    );
  } finally {
    setLlmFetchTransportOverrideForTests(undefined);
  }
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
