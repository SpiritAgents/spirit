import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
} from "../../src/lib/safe-storage.ts";
import { parseToolArgsExcerpt } from "../../src/lib/tool-args-excerpt.ts";

describe("parseToolArgsExcerpt", () => {
  test("parses valid JSON objects and rejects non-objects or malformed JSON", () => {
    assert.deepEqual(parseToolArgsExcerpt(' {"path": "a.ts", "limit": 10} '), {
      path: "a.ts",
      limit: 10,
    });
    assert.equal(parseToolArgsExcerpt(undefined), undefined);
    assert.equal(parseToolArgsExcerpt("   "), undefined);
    assert.equal(parseToolArgsExcerpt("[1, 2, 3]"), undefined);
    assert.equal(parseToolArgsExcerpt('"hello"'), undefined);
    assert.equal(parseToolArgsExcerpt("null"), undefined);
    assert.equal(parseToolArgsExcerpt('{"path": "trunc'), undefined);
  });
});

describe("safe-storage", () => {
  test("gracefully tolerates missing or throwing localStorage", () => {
    const original = globalThis.localStorage;
    try {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: undefined,
      });
      assert.equal(readStorageItem("k"), null);
      assert.doesNotThrow(() => writeStorageItem("k", "v"));
      assert.doesNotThrow(() => removeStorageItem("k"));

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem() {
            throw new Error("denied");
          },
          setItem() {
            throw new Error("quota");
          },
          removeItem() {
            throw new Error("denied");
          },
        },
      });
      assert.equal(readStorageItem("k"), null);
      assert.doesNotThrow(() => writeStorageItem("k", "v"));
      assert.doesNotThrow(() => removeStorageItem("k"));
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: original,
      });
    }
  });
});
