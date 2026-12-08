import assert from "node:assert/strict";
import { test } from "vitest";

import {
  compositeOpaqueSelectionOverSurface,
  stripAnsiSgrSequences,
} from "../../src/lib/shell-tool-xterm-theme.ts";

test("stripAnsiSgrSequences removes truecolor SGR but keeps erase-line CSI", () => {
  const input = "\x1b[38;2;225;80;80;1m×\x1b[0m \x1b[38;2;92;157;255;1mpath\x1b[0m\x1b[2K\rnext";
  const out = stripAnsiSgrSequences(input);
  assert.equal(out.includes("\x1b[38;2"), false);
  assert.equal(out.includes("\x1b[0m"), false);
  assert.equal(out.includes("\x1b[2K"), true);
  assert.equal(out.includes("×"), true);
  assert.equal(out.includes("path"), true);
  assert.equal(out.includes("\rnext"), true);
});

test("compositeOpaqueSelectionOverSurface blends the selection over the surface", () => {
  // The light-mode regression: rgba(0,0,0,0.15) must become a light gray over white, not the
  // pure black xterm's blend over a transparent theme background produced.
  assert.deepEqual(
    compositeOpaqueSelectionOverSurface([0, 0, 0, 0.15], [255, 255, 255, 1]),
    [217, 217, 217],
  );
  assert.deepEqual(
    compositeOpaqueSelectionOverSurface([255, 255, 255, 0.12], [10, 10, 10, 1]),
    [39, 39, 39],
  );
  // An opaque selection wins verbatim; a fully transparent pair has no color at all.
  assert.deepEqual(compositeOpaqueSelectionOverSurface([1, 2, 3, 1], [200, 100, 50, 1]), [1, 2, 3]);
  assert.equal(compositeOpaqueSelectionOverSurface([0, 0, 0, 0], [0, 0, 0, 0]), undefined);
});
