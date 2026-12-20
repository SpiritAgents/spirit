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

test("handles 120k+ line files without stack overflow across exact and trimmed hunks", () => {
  const totalLines = 120_000;
  const lines = Array.from({ length: totalLines }, (_, i) => `  const v_${i} = ${i};   `);
  const input = lines.join("\n");

  const diff = [
    "@@ const v_100 = 100;",
    "   const v_104 = 104;",
    "-  const v_105 = 105;",
    "+  const v_105 = 999;",
    "   const v_106 = 106;",
    "@@   const v_119900 = 119900;   ",
    " const v_119950 = 119950;",
    "-const v_119951 = 119951;",
    "+  const v_119951 = 888;",
    " const v_119952 = 119952;",
    "*** End Patch",
  ].join("\n");

  const result = applyDiff(input, diff);
  const outLines = result.split("\n");
  assert.equal(outLines.length, totalLines);
  assert.equal(outLines[105], "  const v_105 = 999;");
  assert.equal(outLines[119_951], "  const v_119951 = 888;");
  assert.equal(outLines[0], "  const v_0 = 0;   ");
  assert.equal(outLines[totalLines - 1], `  const v_${totalLines - 1} = ${totalLines - 1};   `);
});
