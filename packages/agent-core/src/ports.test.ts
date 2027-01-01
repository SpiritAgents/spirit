import assert from "node:assert/strict";
import { test } from "vitest";

import { normalizeStoredLlmMessage, type JsonObject } from "./ports.js";

test("replaying provider state and tool results isolates nested data and preserves JSON keys", () => {
  const record = JSON.parse('{"__proto__":{"value":1},"constructor":"item"}') as JsonObject;
  const data = { items: [record] };
  const message = normalizeStoredLlmMessage({
    role: "assistant",
    providerState: { producer: { instanceId: "local", model: "model" }, data },
    content: [{ type: "provider-tool", id: "call", name: "lookup", status: "done", output: data }],
  });

  const tool = message.content[0];
  assert.ok(tool?.type === "provider-tool");
  assert.deepEqual(tool.output, data);
  assert.ok(message.providerState);
  assert.deepEqual(message.providerState.data, data);
  const saved = (message.providerState.data as typeof data).items[0]!;
  assert.equal(Object.getPrototypeOf(saved), Object.prototype);
  assert.equal(Object.hasOwn(saved, "__proto__"), true);
  (saved["__proto__"] as JsonObject).value = 2;
  assert.deepEqual(record["__proto__"], { value: 1 });
  assert.deepEqual(tool.output, data);
  data.items.length = 0;
  assert.equal((tool.output as typeof data).items.length, 1);
});
