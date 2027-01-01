import assert from "node:assert/strict";
import { test } from "vitest";

import { buildLspWriteDiagnosticsUi, formatDiagnosticsForLlm } from "./format-diagnostics.js";
import type { LspDiagnostic, LspDiagnosticSeverity } from "./types.js";

function diagnostic(
  message: string,
  line: number,
  severity?: LspDiagnosticSeverity,
  character = 0,
): LspDiagnostic {
  return {
    message,
    range: { start: { line, character }, end: { line, character: character + 1 } },
    ...(severity === undefined ? {} : { severity }),
  };
}

test("a bounded summary preserves ties and counts all visible diagnostics without reordering the UI input", () => {
  const diagnostics = [
    diagnostic("hidden", 0, 4),
    diagnostic("last", 8, 2),
    diagnostic("first tie", 0, 2),
    diagnostic("second tie", 0, 2),
    diagnostic("later tie", 0, 2),
    diagnostic("column", 2, 1, 5),
    diagnostic("default", 2),
    diagnostic("hidden info", 0, 3),
    diagnostic("middle", 1, 1),
    diagnostic("early", 0, 1),
    diagnostic("next", 3, 1),
    diagnostic("end", 4, 1),
  ];
  const original = diagnostics.slice();
  const summary = formatDiagnosticsForLlm("file.py", diagnostics);
  assert.match(summary, /\(8 shown, 2 more omitted\)/u);
  assert.deepEqual(
    summary
      .split("\n")
      .slice(1)
      .map((line) => line.split(": ").at(-1)),
    ["early", "middle", "default", "column", "next", "end", "first tie", "second tie"],
  );
  assert.deepEqual(diagnostics, original);
  const ui = buildLspWriteDiagnosticsUi("file.py", diagnostics);
  assert.equal(ui?.items.length, 10);
  assert.deepEqual(
    ui?.items.slice(-2).map((item) => item.message),
    ["later tie", "last"],
  );
});

test("optional hints participate in severity order and the omission count", () => {
  const diagnostics = Array.from({ length: 12 }, (_, i) => diagnostic("hint " + i, 12 - i, 4));
  diagnostics.push(diagnostic("information", 30, 3));
  const summary = formatDiagnosticsForLlm("file.py", diagnostics, { includeHints: true });
  assert.match(summary, /\(8 shown, 5 more omitted\)/u);
  assert.match(summary.split("\n")[1]!, /information$/u);
  assert.match(summary, /hint 5$/u);
});
