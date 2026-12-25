import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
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
  const body = new FormData();
  try {
    const response = await getLlmFetch()("https://example.com/v1/chat/completions", {
      method: "POST",
      signal: controller.signal,
      body,
    });
    assert.equal(response.status, 200);
    assert.equal(capturedInit?.signal, controller.signal);
    assert.equal(capturedInit?.body, body);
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

test.each([1, 2])("sends %i image files as ordered multipart entries over HTTP", async (count) => {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", request.headers["content-type"] ?? "");
    request.pipe(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const field = count === 1 ? "image" : "image[]";
    const body = new FormData();
    body.set("prompt", "Edit the sky");
    for (let i = 0; i < count; i++) {
      const bytes = Uint8Array.of(0, 255, i);
      body.append(field, new Blob([bytes], { type: "image/png" }), `source-${i}.png`);
    }
    const response = await getLlmFetch()(`http://127.0.0.1:${address.port}/images/edits`, {
      method: "POST",
      body,
    });
    assert.match(response.headers.get("content-type") ?? "", /^multipart\/form-data; boundary=.+/u);
    const received = await response.formData();
    assert.deepEqual([...received.keys()], [...body.keys()]);
    assert.equal(received.get("prompt"), "Edit the sky");
    for (const [index, file] of received.getAll(field).entries()) {
      assert.ok(file instanceof File);
      assert.equal(file.name, `source-${index}.png`);
      assert.equal(file.type, "image/png");
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), Uint8Array.of(0, 255, index));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
