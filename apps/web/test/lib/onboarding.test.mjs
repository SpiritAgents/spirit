import assert from "node:assert/strict";
import { test } from "vitest";

import { createOnboardingTrackpadSwipeTracker } from "../../src/lib/onboarding.ts";

function wheelEvent(overrides = {}) {
  return {
    defaultPrevented: false,
    deltaMode: 0,
    deltaX: 0,
    deltaY: 0,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...overrides,
  };
}

test("trackpad swipe triggers once per horizontal flick and absorbs decaying momentum", () => {
  const tracker = createOnboardingTrackpadSwipeTracker();
  const doc = { querySelector: () => null };

  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 20, deltaY: 1 }), { now: 0, doc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 25, deltaY: 2 }), { now: 16, doc }), null);
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: 20, deltaY: 1 }), { now: 32, doc }),
    "forward",
  );

  // Decaying momentum tail for ~500ms must not trigger a second step.
  const tail = [18, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2, 2, 1, 1];
  for (let i = 0; i < tail.length; i += 1) {
    assert.equal(
      tracker.handleWheel(wheelEvent({ deltaX: tail[i], deltaY: 0 }), {
        now: 48 + i * 32,
        doc,
      }),
      null,
    );
  }

  // After an idle gap >= 140ms, a fresh backward swipe triggers cleanly.
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -35 }), { now: 700, doc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -30 }), { now: 716, doc }), "backward");
});

test("trackpad swipe allows immediate reversal and deliberate rapid follow-up flick", () => {
  const tracker = createOnboardingTrackpadSwipeTracker();
  const doc = { querySelector: () => null };

  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 65 }), { now: 0, doc }), "forward");
  // Immediate reversal after the short bounce guard unlocks without waiting for idle timeout.
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -20 }), { now: 200, doc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -45 }), { now: 216, doc }), "backward");

  // Rapid same-direction follow-up after momentum dips low (re-acceleration).
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -4 }), { now: 350, doc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -24 }), { now: 520, doc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: -40 }), { now: 536, doc }), "backward");
});

test("trackpad swipe locks out vertical scrolls even with horizontal drift", () => {
  const tracker = createOnboardingTrackpadSwipeTracker();
  const doc = { querySelector: () => null };

  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 3, deltaY: 16 }), { now: 0, doc }), null);
  for (let i = 1; i <= 10; i += 1) {
    assert.equal(
      tracker.handleWheel(wheelEvent({ deltaX: 15, deltaY: 2 }), { now: i * 16, doc }),
      null,
    );
  }
});

test("trackpad swipe ignores non-pixel wheels, modifiers, open overlays, and horizontal scroll room", () => {
  const tracker = createOnboardingTrackpadSwipeTracker();
  const clearDoc = { querySelector: () => null };

  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaMode: 1, deltaX: 100 }), { now: 0, doc: clearDoc }),
    null,
  );
  assert.equal(
    tracker.handleWheel(wheelEvent({ ctrlKey: true, deltaX: 100 }), { now: 16, doc: clearDoc }),
    null,
  );
  assert.equal(
    tracker.handleWheel(wheelEvent({ shiftKey: true, deltaX: 100 }), { now: 32, doc: clearDoc }),
    null,
  );

  const openDialogDoc = {
    querySelector: (selector) =>
      selector.includes('[data-slot="dialog-content"][data-state="open"]') ? {} : null,
  };
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: 100 }), { now: 48, doc: openDialogDoc }),
    null,
  );

  const scrollableInput = {
    tagName: "INPUT",
    scrollWidth: 300,
    clientWidth: 100,
    scrollLeft: 0,
    parentElement: null,
  };
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: 100, target: scrollableInput }), {
      now: 250,
      doc: clearDoc,
    }),
    null,
  );
});

test("trackpad swipe inverts forward/backward in RTL while preserving physical momentum checks", () => {
  const tracker = createOnboardingTrackpadSwipeTracker();
  const rtlDoc = { querySelector: () => null, documentElement: { dir: "rtl" } };

  // Swiping right (negative deltaX) advances forward in RTL.
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: -25, deltaY: 1 }), { now: 0, doc: rtlDoc }),
    null,
  );
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: -45, deltaY: 1 }), { now: 16, doc: rtlDoc }),
    "forward",
  );

  // Decaying negative momentum tail is absorbed.
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: -12, deltaY: 0 }), { now: 48, doc: rtlDoc }),
    null,
  );

  // Reversing to positive deltaX triggers backward in RTL.
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 25 }), { now: 220, doc: rtlDoc }), null);
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: 45 }), { now: 236, doc: rtlDoc }),
    "backward",
  );

  // Rapid same-direction reacceleration in positive deltaX triggers backward again.
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 4 }), { now: 350, doc: rtlDoc }), null);
  assert.equal(tracker.handleWheel(wheelEvent({ deltaX: 24 }), { now: 520, doc: rtlDoc }), null);
  assert.equal(
    tracker.handleWheel(wheelEvent({ deltaX: 40 }), { now: 536, doc: rtlDoc }),
    "backward",
  );
});
