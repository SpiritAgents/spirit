import { expect, test, vi } from "vitest";

import { persistForkSource } from "./fork-session-host.js";
import { createEmptySessionBundle, type SessionBundle } from "./session-bundle.js";
import {
  markTimelinesPersisted,
  persistDesktopSessionBundle,
  type TimelinePushTarget,
} from "./session-persistence.js";

function sourceWithFailedPush(failRetry: boolean) {
  const source = createEmptySessionBundle("/workspace");
  source.storedInDaemon = true;
  source.messageTimeline.beginUserTurn("First");
  source.messageTimeline.materializeCompletedAssistantText("Earlier");
  markTimelinesPersisted(source, 1);
  source.messageTimeline.beginUserTurn("Second");
  source.messageTimeline.materializeCompletedAssistantText("Latest");
  let rejectPush: () => void;
  const pushDesktopTimeline = vi.fn<TimelinePushTarget["pushDesktopTimeline"]>((_, onFailure) => {
    rejectPush = onFailure;
  });
  const runtime = {
    isBusy: () => false,
    needsProjection: () => false,
    presentationSequence: () => 2,
    pushDesktopTimeline,
    async timelinePushesSettled() {
      await Promise.resolve();
      if (failRetry || pushDesktopTimeline.mock.calls.length === 1) rejectPush();
    },
  };
  source.runtime = runtime as unknown as SessionBundle["runtime"];
  return { source, pushes: pushDesktopTimeline.mock.calls };
}

test("fork waits for timeline delivery and resends every turn after a failed delta", async () => {
  const { source, pushes } = sourceWithFailedPush(false);
  await persistForkSource({ persistSessionBundle: persistDesktopSessionBundle }, source);
  expect(pushes.map(([update]) => update.turns.map(({ position }) => position))).toEqual([
    [1],
    [0, 1],
  ]);
});

test("fork stops when the daemon still lacks the current timeline after retry", async () => {
  const { source } = sourceWithFailedPush(true);
  await expect(
    persistForkSource({ persistSessionBundle: persistDesktopSessionBundle }, source),
  ).rejects.toThrow();
});
