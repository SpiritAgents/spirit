import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createOnboardingTrackpadSwipeTracker,
  resolveLaunchSplashActive,
  resolveOnboardingCompletedKnown,
  resolveOnboardingExpected,
  resolveOnboardingVisible,
  shouldTriggerOnboardingEnterAdvance,
} from "../../src/lib/onboarding.ts";

test("resolveOnboardingExpected shows wizard before snapshot is ready", () => {
  assert.equal(
    resolveOnboardingExpected({
      onboardingCompleted: false,
      dismissedThisSession: false,
    }),
    true,
  );
});

test("resolveOnboardingExpected hides wizard once onboarding completed", () => {
  assert.equal(
    resolveOnboardingExpected({
      onboardingCompleted: true,
      dismissedThisSession: false,
    }),
    false,
  );
});

test("resolveOnboardingExpected never re-shows after dismissal in the same session", () => {
  assert.equal(
    resolveOnboardingExpected({
      onboardingCompleted: false,
      dismissedThisSession: true,
    }),
    false,
  );
});

test("resolveOnboardingVisible shows wizard when onboarding not completed", () => {
  assert.equal(
    resolveOnboardingVisible({
      snapshotReady: true,
      onboardingCompleted: false,
      dismissedThisSession: false,
    }),
    true,
  );
});

test("resolveOnboardingVisible hides wizard once onboarding completed", () => {
  assert.equal(
    resolveOnboardingVisible({
      snapshotReady: true,
      onboardingCompleted: true,
      dismissedThisSession: false,
    }),
    false,
  );
});

test("resolveOnboardingVisible hides wizard before snapshot is ready", () => {
  assert.equal(
    resolveOnboardingVisible({
      snapshotReady: false,
      onboardingCompleted: false,
      dismissedThisSession: false,
    }),
    false,
  );
});

test("resolveOnboardingVisible never re-shows after dismissal in the same session", () => {
  assert.equal(
    resolveOnboardingVisible({
      snapshotReady: true,
      onboardingCompleted: false,
      dismissedThisSession: true,
    }),
    false,
  );
});

test("resolveOnboardingCompletedKnown uses snapshot once ready", () => {
  assert.deepEqual(
    resolveOnboardingCompletedKnown({
      snapshotReady: true,
      snapshotOnboardingCompleted: true,
      storedOnboardingCompleted: false,
    }),
    { known: true, completed: true },
  );
});

test("resolveOnboardingCompletedKnown uses on-disk flag before snapshot", () => {
  assert.deepEqual(
    resolveOnboardingCompletedKnown({
      snapshotReady: false,
      snapshotOnboardingCompleted: false,
      storedOnboardingCompleted: false,
    }),
    { known: true, completed: false },
  );
  assert.deepEqual(
    resolveOnboardingCompletedKnown({
      snapshotReady: false,
      snapshotOnboardingCompleted: false,
      storedOnboardingCompleted: true,
    }),
    { known: true, completed: true },
  );
});

test("resolveOnboardingCompletedKnown stays unknown without snapshot or disk read", () => {
  assert.deepEqual(
    resolveOnboardingCompletedKnown({
      snapshotReady: false,
      snapshotOnboardingCompleted: false,
      storedOnboardingCompleted: undefined,
    }),
    { known: false, completed: false },
  );
});

test("resolveLaunchSplashActive skips splash when OOBE is visible before snapshot", () => {
  assert.equal(
    resolveLaunchSplashActive({
      snapshotReady: false,
      onboardingVisible: true,
      hasHostError: false,
      hasRuntimeError: false,
    }),
    false,
  );
});

test("resolveLaunchSplashActive keeps splash for returning users before snapshot", () => {
  assert.equal(
    resolveLaunchSplashActive({
      snapshotReady: false,
      onboardingVisible: false,
      hasHostError: false,
      hasRuntimeError: false,
    }),
    true,
  );
});

test("resolveLaunchSplashActive hides splash once snapshot is ready", () => {
  assert.equal(
    resolveLaunchSplashActive({
      snapshotReady: true,
      onboardingVisible: false,
      hasHostError: false,
      hasRuntimeError: false,
    }),
    false,
  );
});

function enterKeyEvent(overrides = {}) {
  return {
    key: "Enter",
    defaultPrevented: false,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 13,
    target: null,
    ...overrides,
  };
}

function fakeElement(matchedSelectors = []) {
  return {
    isContentEditable: false,
    closest(selector) {
      return matchedSelectors.some((token) => selector.includes(token)) ? this : null;
    },
  };
}

test("shouldTriggerOnboardingEnterAdvance allows plain Enter when nothing interactive is focused", () => {
  const nonInteractive = fakeElement([]);
  assert.equal(
    shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ target: nonInteractive }), {
      activeElement: nonInteractive,
      doc: { querySelector: () => null },
    }),
    true,
  );
});

test("shouldTriggerOnboardingEnterAdvance ignores modifiers, repeat, IME composing, and prevented events", () => {
  const opts = { activeElement: null, doc: { querySelector: () => null } };
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ key: " " }), opts), false);
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ repeat: true }), opts), false);
  assert.equal(
    shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ defaultPrevented: true }), opts),
    false,
  );
  assert.equal(
    shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ isComposing: true }), opts),
    false,
  );
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ keyCode: 229 }), opts), false);
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ shiftKey: true }), opts), false);
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ metaKey: true }), opts), false);
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ ctrlKey: true }), opts), false);
  assert.equal(shouldTriggerOnboardingEnterAdvance(enterKeyEvent({ altKey: true }), opts), false);
});

test("shouldTriggerOnboardingEnterAdvance blocks when a clickable or editable element is focused", () => {
  const doc = { querySelector: () => null };
  for (const token of ["button", "a[href]", "input", '[role="radio"]', '[role="switch"]']) {
    const focused = fakeElement([token]);
    assert.equal(
      shouldTriggerOnboardingEnterAdvance(enterKeyEvent(), { activeElement: focused, doc }),
      false,
    );
  }
  assert.equal(
    shouldTriggerOnboardingEnterAdvance(enterKeyEvent(), {
      activeElement: { isContentEditable: true, closest: () => null },
      doc,
    }),
    false,
  );
});

test("shouldTriggerOnboardingEnterAdvance blocks when a modal or popup overlay is open", () => {
  const doc = {
    querySelector: (selector) =>
      selector.includes('[data-slot="dialog-content"][data-state="open"]') ? {} : null,
  };
  assert.equal(
    shouldTriggerOnboardingEnterAdvance(enterKeyEvent(), { activeElement: null, doc }),
    false,
  );
});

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
