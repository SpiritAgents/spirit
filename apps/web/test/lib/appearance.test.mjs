import assert from "node:assert/strict";
import { test } from "vitest";

import { applyAppearanceToDocument, APPEARANCE_SWITCHING_CLASS } from "../../src/lib/appearance.ts";

function withDocumentAppearance(run) {
  const classes = new Set();
  const dataset = {};
  const previousDocument = globalThis.document;
  const previousRaf = globalThis.requestAnimationFrame;
  const frames = [];
  globalThis.document = {
    documentElement: {
      classList: {
        add(name) {
          classes.add(name);
        },
        remove(name) {
          classes.delete(name);
        },
        toggle(name, force) {
          if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
        contains(name) {
          return classes.has(name);
        },
      },
      dataset,
      offsetHeight: 0,
    },
  };
  globalThis.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  const flushPaint = () => {
    const queued = frames.splice(0);
    for (const callback of queued) {
      callback(0);
    }
  };
  try {
    return run({ classes, dataset, flushPaint });
  } finally {
    globalThis.document = previousDocument;
    globalThis.requestAnimationFrame = previousRaf;
  }
}

test("applyAppearanceToDocument holds spirit-appearance-switching until after the next paint", () => {
  withDocumentAppearance(({ classes, dataset, flushPaint }) => {
    applyAppearanceToDocument("dark");
    assert.equal(classes.has("dark"), true);
    assert.equal(classes.has(APPEARANCE_SWITCHING_CLASS), true);
    assert.equal(dataset.spiritAppearance, "dark");

    flushPaint();
    assert.equal(classes.has(APPEARANCE_SWITCHING_CLASS), true);

    flushPaint();
    assert.equal(classes.has(APPEARANCE_SWITCHING_CLASS), false);
    assert.equal(classes.has("dark"), true);
  });
});

test("applyAppearanceToDocument does not re-enter appearance-switching when tokens are unchanged", () => {
  withDocumentAppearance(({ classes, dataset, flushPaint }) => {
    applyAppearanceToDocument("light");
    flushPaint();
    flushPaint();
    assert.equal(classes.has(APPEARANCE_SWITCHING_CLASS), false);
    assert.equal(dataset.spiritAppearance, "light");

    applyAppearanceToDocument("light");
    assert.equal(classes.has(APPEARANCE_SWITCHING_CLASS), false);
  });
});
