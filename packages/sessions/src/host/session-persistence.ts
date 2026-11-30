import { createHash } from "node:crypto";

import type { TimelineTurnsUpdate } from "@spiritagent/api/stored-sessions";

import {
  normalizeTimelineSnapshotForPersistence,
  type PersistedDesktopTimelineTurnSnapshot,
} from "./chat-schema.js";
import type { PersistedSessionState, SessionBundle } from "./session-bundle.js";
import { buildSessionClientState, serializeSubagentTimelinesFromMessages } from "./sessions.js";
import { updateDaemonSession } from "./daemon-sessions.js";

/** The part of a daemon runtime that stores a session's client-pushed timeline. */
export interface TimelinePushTarget {
  isBusy(): boolean;
  needsProjection(): boolean;
  /** Presentation sequence the projected timeline reflects. */
  presentationSequence(): number;
  pushDesktopTimeline(
    update: TimelineTurnsUpdate & {
      subagentTimelines?: Record<string, TimelineTurnsUpdate>;
      retainSubagentTimelines?: string[];
    },
    onFailure: () => void,
  ): void;
}

function turnFingerprint(turn: unknown): string {
  return createHash("sha256").update(JSON.stringify(turn), "utf8").digest("base64url").slice(0, 22);
}

/** The turns that differ from what is stored, or nothing when the timeline is unchanged. */
function changedTurns(
  turns: readonly unknown[],
  stored: readonly string[] | undefined,
): { update: TimelineTurnsUpdate; fingerprints: string[] } | undefined {
  const fingerprints = turns.map(turnFingerprint);
  const changed = turns.flatMap((turn, position) =>
    stored?.[position] === fingerprints[position] ? [] : [{ position, turn }],
  );
  if (stored && changed.length === 0 && stored.length === turns.length) {
    return undefined;
  }
  return { update: { turnCount: turns.length, turns: changed }, fingerprints };
}

function persistedTimelines(bundle: SessionBundle): {
  timeline: PersistedDesktopTimelineTurnSnapshot[];
  subagentTimelines: Record<string, PersistedDesktopTimelineTurnSnapshot[]>;
} {
  return {
    timeline: normalizeTimelineSnapshotForPersistence(bundle.messageTimeline.snapshot()),
    subagentTimelines:
      serializeSubagentTimelinesFromMessages(bundle.subagentDesktopMessagesBySessionId) ?? {},
  };
}

/**
 * Records the bundle's timelines as what the daemon holds: right after loading them.
 * `presentationSequence` is the sequence the daemon stored its timeline at.
 */
export function markTimelinesPersisted(bundle: SessionBundle, presentationSequence?: number): void {
  const { timeline, subagentTimelines } = persistedTimelines(bundle);
  bundle.persisted.presentationSequence = presentationSequence;
  bundle.persisted.timeline = timeline.map(turnFingerprint);
  bundle.persisted.subagentTimelines = new Map(
    Object.entries(subagentTimelines).map(([id, turns]) => [id, turns.map(turnFingerprint)]),
  );
}

/** Records the bundle's client state as what the daemon holds: right after loading it. */
export function markClientStatePersisted(bundle: SessionBundle): void {
  bundle.persisted.clientState = JSON.stringify(buildSessionClientState(bundle));
}

export function createPersistedSessionState(): PersistedSessionState {
  return { timeline: [], subagentTimelines: new Map(), clientState: "{}" };
}

/**
 * Sends the turns that changed since the last push. A timeline is stored together with the
 * presentation sequence it reflects, so it is pushed only while it is settled: a client that
 * reconnects rebuilds a running turn from the last settled timeline and the daemon's journal.
 */
export function pushChangedTimelines(
  persisted: PersistedSessionState,
  runtime: TimelinePushTarget,
  timelines: {
    timeline: readonly unknown[];
    subagentTimelines?: Record<string, readonly unknown[]>;
  },
): void {
  if (runtime.isBusy() || runtime.needsProjection()) {
    return;
  }
  const subagentTimelines = timelines.subagentTimelines ?? {};
  const main = changedTurns(timelines.timeline, persisted.timeline);
  const stored = persisted.subagentTimelines;
  const subagents = Object.entries(subagentTimelines).flatMap(([id, turns]) => {
    const changed = changedTurns(turns, stored.get(id));
    return changed ? [{ id, ...changed }] : [];
  });
  const removed = [...stored.keys()].some((id) => !(id in subagentTimelines));
  // A push also tells the daemon which journal entries the stored timeline covers.
  const presentationSequence = runtime.presentationSequence();
  const acknowledged = persisted.presentationSequence === presentationSequence;
  if (!main && subagents.length === 0 && !removed && acknowledged) {
    return;
  }
  runtime.pushDesktopTimeline(
    {
      ...(main?.update ?? { turnCount: timelines.timeline.length, turns: [] }),
      ...(subagents.length > 0
        ? {
            subagentTimelines: Object.fromEntries(subagents.map(({ id, update }) => [id, update])),
          }
        : {}),
      ...(removed ? { retainSubagentTimelines: Object.keys(subagentTimelines) } : {}),
    },
    // What the daemon holds is unknown after a failed push; the next one sends every turn.
    () => {
      persisted.timeline = undefined;
      persisted.subagentTimelines = new Map();
      persisted.presentationSequence = undefined;
    },
  );
  persisted.presentationSequence = presentationSequence;
  if (main) {
    persisted.timeline = main.fingerprints;
  }
  for (const { id, fingerprints } of subagents) {
    stored.set(id, fingerprints);
  }
  for (const id of stored.keys()) {
    if (!(id in subagentTimelines)) {
      stored.delete(id);
    }
  }
}

/**
 * Stores what the Workbench owns of a session in the daemon: its timeline, and the small
 * client state the daemon does not interpret. Nothing is sent when nothing changed.
 */
export async function persistDesktopSessionBundle(
  bundle: SessionBundle,
  runtime: TimelinePushTarget | undefined = bundle.runtime,
): Promise<void> {
  if (bundle.activeSession?.kind === "ephemeral" || !bundle.storedInDaemon) {
    return;
  }
  // The user turn of a worktree bootstrap is shown before the daemon has started it, and
  // deferred events are projected later: either way the timeline is ahead of or behind its
  // presentation sequence.
  if (
    runtime &&
    bundle.deferredRuntimeHostEvents.length === 0 &&
    !bundle.pendingWorktreeBootstrap
  ) {
    pushChangedTimelines(bundle.persisted, runtime, persistedTimelines(bundle));
  }
  const clientState = buildSessionClientState(bundle);
  const serialized = JSON.stringify(clientState);
  if (serialized !== bundle.persisted.clientState) {
    bundle.persisted.clientState = serialized;
    await updateDaemonSession(bundle.id, {
      clientState: clientState as Record<string, unknown>,
    });
  }
}
