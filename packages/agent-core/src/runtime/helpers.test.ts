import assert from "node:assert/strict";
import { test } from "vitest";

import { referencedPathsFromInput } from "./helpers.js";

test("workspace references after pasted text retain their order across Unicode whitespace", () => {
  const log = "Request failed after three attempts.\n".repeat(512);
  assert.deepEqual(referencedPathsFromInput(log), []);
  assert.deepEqual(
    referencedPathsFromInput(`${log}See\u3000@src\\item.ts\n@notes.md @src/item.ts`),
    ["src/item.ts", "notes.md"],
  );
});
