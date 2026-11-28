import assert from "node:assert/strict";
import { test } from "vitest";

import {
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
