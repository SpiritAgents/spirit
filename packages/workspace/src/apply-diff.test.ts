import assert from "node:assert/strict";
import { test } from "vitest";

import { applyDiff } from "./apply-diff.js";

test("file creation accepts additions with or without a hunk anchor", () => {
  for (const anchor of ["", "@@\n", "@@ context line\n"]) {
    assert.equal(
      applyDiff("", anchor + "+line one\n+line two\n*** End Patch", "create"),
      "line one\nline two",
    );
  }
});

test("updates preserve line endings and the final newline", () => {
  const diff = ["@@ ", " alpha", "-beta", "+BETA", " gamma", "*** End Patch"].join("\n");
  assert.equal(applyDiff("alpha\nbeta\ngamma", diff), "alpha\nBETA\ngamma");
  assert.equal(applyDiff("alpha\r\nbeta\r\ngamma\r\n", diff), "alpha\r\nBETA\r\ngamma\r\n");
});
