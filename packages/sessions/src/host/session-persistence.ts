import { createHash } from "node:crypto";

import type { TimelineTurnsUpdate } from "@spiritagent/api/stored-sessions";

import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import {
  normalizeTimelineSnapshotForPersistence,
  type PersistedDesktopTimelineTurnSnapshot,
} from "./chat-schema.js";
import type { DesktopTimelineTurnSnapshot } from "./message-timeline.js";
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

const MAX_SNAPSHOT_NODES = 4096;

type IdentitySnapshotNode =
  | { kind: "primitive"; value: string | number | boolean | null | undefined }
  | { kind: "array"; items: IdentitySnapshotNode[] }
  | { kind: "object"; keys: string[]; values: IdentitySnapshotNode[] };

interface CachedTurnFingerprint {
  fingerprint: string;
  snapshot: IdentitySnapshotNode;
}

interface CachedNormalizedTurn {
  snapshot: IdentitySnapshotNode;
  normalized: PersistedDesktopTimelineTurnSnapshot | null;
}

interface CachedSubagentTimeline {
  snapshot: IdentitySnapshotNode;
  turns: PersistedDesktopTimelineTurnSnapshot[];
}

const turnFingerprintCache = new WeakMap<object, CachedTurnFingerprint>();
const bundleNormalizedTurnCache = new WeakMap<SessionBundle, Map<number, CachedNormalizedTurn>>();
const subagentTimelineCache = new WeakMap<ConversationMessageSnapshot[], CachedSubagentTimeline>();

function captureIdentitySnapshot(
  value: unknown,
  budget: { remaining: number },
): IdentitySnapshotNode | null {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return { kind: "primitive", value };
  }
  if (typeof value !== "object") {
    return null;
  }
  if (budget.remaining <= 0) {
    return null;
  }
  budget.remaining -= 1;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || "toJSON" in value) {
      return null;
    }
    const items: IdentitySnapshotNode[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child = captureIdentitySnapshot(value[index], budget);
      if (!child) {
        return null;
      }
      items.push(child);
    }
    return { kind: "array", items };
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const values: IdentitySnapshotNode[] = [];
  for (let index = 0; index < keys.length; index += 1) {
    const child = captureIdentitySnapshot(record[keys[index]!], budget);
    if (!child) {
      return null;
    }
    values.push(child);
  }
  return { kind: "object", keys, values };
}

function matchesIdentitySnapshot(value: unknown, node: IdentitySnapshotNode): boolean {
  if (node.kind === "primitive") {
    return Object.is(value, node.value);
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (node.kind === "array") {
    if (
      !Array.isArray(value) ||
      value.length !== node.items.length ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      "toJSON" in value
    ) {
      return false;
    }
    for (let index = 0; index < node.items.length; index += 1) {
      if (!matchesIdentitySnapshot(value[index], node.items[index]!)) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || "toJSON" in value) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== node.keys.length) {
    return false;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    if (key !== node.keys[index] || !matchesIdentitySnapshot(record[key], node.values[index]!)) {
      return false;
    }
  }
  return true;
}

function hashTurnPayload(turn: unknown): string {
  return createHash("sha256").update(JSON.stringify(turn), "utf8").digest("base64url").slice(0, 22);
}

function turnFingerprint(turn: unknown): string {
  if (typeof turn === "object" && turn !== null) {
    const cached = turnFingerprintCache.get(turn);
    if (cached && matchesIdentitySnapshot(turn, cached.snapshot)) {
      return cached.fingerprint;
    }
    const fingerprint = hashTurnPayload(turn);
    const snapshot = captureIdentitySnapshot(turn, { remaining: MAX_SNAPSHOT_NODES });
    if (snapshot) {
      turnFingerprintCache.set(turn, { fingerprint, snapshot });
    } else {
      turnFingerprintCache.delete(turn);
    }
    return fingerprint;
  }
  return hashTurnPayload(turn);
}

/** The turns that differ from what is stored, or nothing when the timeline is unchanged. */
function changedTurns(
  turns: readonly unknown[],
  stored: readonly string[] | undefined,
): { update: TimelineTurnsUpdate; fingerprints: string[] } | undefined {
  const fingerprints: string[] = [];
  const changed: Array<{ position: number; turn: unknown }> = [];
  for (let position = 0; position < turns.length; position += 1) {
    const turn = turns[position];
    const fingerprint = turnFingerprint(turn);
    fingerprints.push(fingerprint);
    if (stored?.[position] !== fingerprint) {
      changed.push({ position, turn });
    }
  }
  if (stored && changed.length === 0 && stored.length === turns.length) {
    return undefined;
  }
  return { update: { turnCount: turns.length, turns: changed }, fingerprints };
}

function normalizeTimelineCached(
  bundle: SessionBundle,
  snapshot: readonly DesktopTimelineTurnSnapshot[],
): PersistedDesktopTimelineTurnSnapshot[] {
  const previousByTurnId = bundleNormalizedTurnCache.get(bundle);
  const nextByTurnId = new Map<number, CachedNormalizedTurn>();
  const result: PersistedDesktopTimelineTurnSnapshot[] = [];
  for (const turn of snapshot) {
    const cached = previousByTurnId?.get(turn.turnId);
    if (cached && matchesIdentitySnapshot(turn, cached.snapshot)) {
      nextByTurnId.set(turn.turnId, cached);
      if (cached.normalized !== null) {
        result.push(cached.normalized);
      }
      continue;
    }
    const normalized = normalizeTimelineSnapshotForPersistence([turn])[0] ?? null;
    const identity = captureIdentitySnapshot(turn, { remaining: MAX_SNAPSHOT_NODES });
    if (identity) {
      nextByTurnId.set(turn.turnId, { snapshot: identity, normalized });
    }
    if (normalized !== null) {
      result.push(normalized);
    }
  }
  bundleNormalizedTurnCache.set(bundle, nextByTurnId);
  return result;
}

function serializeSubagentTimelinesCached(
  record: Map<string, ConversationMessageSnapshot[]>,
): Record<string, PersistedDesktopTimelineTurnSnapshot[]> {
  if (record.size === 0) {
    return {};
  }
  const serialized: Record<string, PersistedDesktopTimelineTurnSnapshot[]> = {};
  for (const [sessionId, messages] of record.entries()) {
    if (messages.length === 0) {
      continue;
    }
    const cached = subagentTimelineCache.get(messages);
    if (cached && matchesIdentitySnapshot(messages, cached.snapshot)) {
      if (cached.turns.length > 0) {
        serialized[sessionId] = cached.turns;
      }
      continue;
    }
    const single = new Map<string, ConversationMessageSnapshot[]>([[sessionId, messages]]);
    const turns = serializeSubagentTimelinesFromMessages(single)?.[sessionId] ?? [];
    const identity = captureIdentitySnapshot(messages, { remaining: MAX_SNAPSHOT_NODES });
    if (identity) {
      subagentTimelineCache.set(messages, { snapshot: identity, turns });
    } else {
      subagentTimelineCache.delete(messages);
    }
    if (turns.length > 0) {
      serialized[sessionId] = turns;
    }
  }
  return serialized;
}

function persistedTimelines(bundle: SessionBundle): {
  timeline: PersistedDesktopTimelineTurnSnapshot[];
  subagentTimelines: Record<string, PersistedDesktopTimelineTurnSnapshot[]>;
} {
  return {
    timeline: normalizeTimelineCached(bundle, bundle.messageTimeline.snapshot()),
    subagentTimelines: serializeSubagentTimelinesCached(bundle.subagentDesktopMessagesBySessionId),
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
