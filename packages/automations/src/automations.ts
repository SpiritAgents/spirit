import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type {
  AutomationTimeSchedule,
  AutomationTrigger,
  AutomationCreateInput,
  AutomationDefinition,
  AutomationRun,
  AutomationListItem,
} from "@spiritagent/extension-sdk/automation";
import type { JsonObject } from "@spiritagent/agent-core";
import { normalizeEffortToken, type EffortToken } from "@spiritagent/provider";

import { parseModelRef, type ModelRef } from "@spiritagent/config/schema";
import { serializeByPath, writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { tryAcquireFileLease, withFileWriteLock } from "@spiritagent/config/write-lock";

import { formatTriggerLabel, normalizeAutomationTrigger } from "./triggers.js";

export * from "./triggers.js";
export type * from "@spiritagent/extension-sdk/automation";

type ApprovalLevel = "default" | "bypass-approval";

function normalizeApprovalLevel(value: unknown): ApprovalLevel {
  return value === "bypass-approval" ? value : "default";
}

export type ValidatedAutomationCreateInput = Omit<AutomationCreateInput, "trigger"> & {
  trigger: AutomationTrigger;
};
export type ValidatedAutomationUpdateInput = Partial<ValidatedAutomationCreateInput>;

interface HostAutomationFile {
  version: 1;
  definition: AutomationDefinition;
  runs: AutomationRun[];
}

interface AutomationFileSummary {
  definition: AutomationDefinition;
  hasRunning: boolean;
  lastRunAtUnixMs?: number;
}

const MAX_CONCURRENT_FILE_READS = 8;

const AUTOMATIONS_DIR_NAME = "automations";

export function automationsDirPath(spiritDataDir: string): string {
  return path.join(spiritDataDir, AUTOMATIONS_DIR_NAME);
}

export function automationFilePath(spiritDataDir: string, automationId: string): string {
  if (typeof automationId !== "string" || !/^[A-Za-z0-9_-]+$/u.test(automationId)) {
    throw new Error("Invalid automation ID.");
  }
  return path.join(automationsDirPath(spiritDataDir), `${automationId}.json`);
}

export function createHostAutomationStore(spiritDataDir: string): HostAutomationStore {
  return new HostAutomationStore(spiritDataDir);
}

export function reconcileAutomationTriggerState(
  previous: AutomationTrigger,
  next: AutomationTrigger,
): AutomationTrigger {
  if (next.kind !== "time") {
    const previousState =
      previous.kind !== "time" &&
      previous.kind === next.kind &&
      isDeepStrictEqual(previous.config, next.config)
        ? previous.state
        : undefined;
    const { state: _ignoredNextState, ...nextWithoutState } = next;
    return {
      ...nextWithoutState,
      ...(previousState ? { state: previousState } : {}),
    };
  }
  return next;
}

/** The most recent due time (<= nowMs). Computed in local time; DST is handled by Date semantics. */
export function mostRecentDueAt(schedule: AutomationTimeSchedule, nowMs: number): number {
  const now = new Date(nowMs);
  if (schedule.kind === "hourly") {
    return now.setMinutes(0, 0, 0);
  }

  const daysSinceScheduledDay =
    schedule.kind === "daily" ? 0 : (now.getDay() - schedule.weekday + 7) % 7;
  const daysBetweenRuns = schedule.kind === "daily" ? 1 : 7;
  // Set the date and wall-clock time together so a DST gap affects only its own date.
  const dueAt = (daysAgo: number): number =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - daysAgo,
      schedule.hour,
      schedule.minute,
    ).getTime();
  const candidate = dueAt(daysSinceScheduledDay);
  return candidate > nowMs ? dueAt(daysSinceScheduledDay + daysBetweenRuns) : candidate;
}

/**
 * An undefined last firing catches up immediately. Pass the creation time for new automations to
 * skip earlier slots.
 */
export function shouldFireNow(
  schedule: AutomationTimeSchedule,
  lastFiredMs: number | undefined,
  nowMs: number,
): boolean {
  const dueAt = mostRecentDueAt(schedule, nowMs);
  if (lastFiredMs === undefined) {
    return true;
  }
  return floorToMinute(lastFiredMs) < dueAt;
}

export type AutomationRunSource =
  | { kind: "manual" }
  | { kind: "schedule"; now: number }
  | { kind: "event"; eventId: string; checkpoint: JsonObject };

function failInterruptedRuns(file: HostAutomationFile): boolean {
  let changed = false;
  for (const run of file.runs) {
    if (run.status !== "running") continue;
    run.status = "failed";
    run.completedAtUnixMs = Date.now();
    run.error = "Run interrupted: application exited before the run completed.";
    file.definition.updatedAtUnixMs = run.completedAtUnixMs;
    changed = true;
  }
  return changed;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results: R[] = Array.from({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index]!, index);
      }
    }),
  );
  return results;
}

export class HostAutomationStore {
  constructor(private readonly spiritDataDir: string) {}

  /** More than one daemon may be sharing this installation during startup or handoff. */
  tryAcquireSchedule() {
    return tryAcquireFileLease(
      path.join(automationsDirPath(this.spiritDataDir), ".scheduler.lock"),
    );
  }

  /** Manual runs can come from a peer even while another daemon owns the schedule. */
  private tryAcquireRun(id: string) {
    return tryAcquireFileLease(`${automationFilePath(this.spiritDataDir, id)}.run.lock`);
  }

  private write<T>(id: string, work: () => Promise<T>): Promise<T> {
    const file = automationFilePath(this.spiritDataDir, id);
    return serializeByPath(file, () => withFileWriteLock(`${file}.lock`, work));
  }

  /**
   * A peer running a task manually can exit while this daemon still owns the
   * schedule. Check outstanding runs during the same scan that finds due work.
   */
  async scanSchedule(): Promise<{ definitions: AutomationDefinition[]; recovered: boolean }> {
    const files = await this.listAutomationFiles();
    const summaries = await mapWithConcurrency(files, MAX_CONCURRENT_FILE_READS, (filePath) =>
      this.loadFileSummaryAt(filePath),
    );
    const definitions: AutomationDefinition[] = [];
    let recovered = false;
    for (const summary of summaries) {
      if (!summary) continue;
      let definition: AutomationDefinition | undefined = summary.definition;
      if (summary.hasRunning) {
        const { id } = summary.definition;
        const release = await this.tryAcquireRun(id);
        if (release) {
          try {
            const updated = await this.write(id, async () => {
              const current = await this.loadFile(id);
              if (current && failInterruptedRuns(current)) {
                await this.saveFile(id, current);
                recovered = true;
              }
              return current;
            });
            definition = updated?.definition;
          } finally {
            await release();
          }
        }
      }
      if (definition?.enabled) definitions.push(definition);
    }
    return { definitions, recovered };
  }

  async listSummaries(): Promise<AutomationListItem[]> {
    const files = await this.listAutomationFiles();
    const loaded = await mapWithConcurrency(files, MAX_CONCURRENT_FILE_READS, (filePath) =>
      this.loadFileSummaryAt(filePath),
    );
    const summaries: AutomationListItem[] = [];
    for (const entry of loaded) {
      if (!entry) {
        continue;
      }
      const { definition, lastRunAtUnixMs } = entry;
      summaries.push({
        id: definition.id,
        title: definition.title,
        scheduleLabel: formatTriggerLabel(definition.trigger),
        trigger: definition.trigger,
        enabled: definition.enabled,
        ...(definition.triggerError ? { triggerError: definition.triggerError } : {}),
        ...(lastRunAtUnixMs !== undefined ? { lastRunAtUnixMs } : {}),
        updatedAtUnixMs: definition.updatedAtUnixMs,
      });
    }
    return summaries.sort((left, right) => right.updatedAtUnixMs - left.updatedAtUnixMs);
  }

  async get(
    automationId: string,
  ): Promise<{ definition: AutomationDefinition; runs: AutomationRun[] } | undefined> {
    const file = await this.loadFile(automationId);
    if (!file) {
      return undefined;
    }
    return {
      definition: { ...file.definition },
      runs: [...file.runs],
    };
  }

  async create(input: ValidatedAutomationCreateInput): Promise<AutomationDefinition> {
    const now = Date.now();
    const trigger = normalizeAutomationTrigger(input.trigger);
    if (!trigger) {
      throw new Error("Invalid automation trigger.");
    }
    if (trigger.kind !== "time") {
      delete trigger.state;
    }
    const effort =
      input.effort !== undefined ? normalizeAutomationEffort(input.effort, "effort") : undefined;
    const definition: AutomationDefinition = {
      id: randomUUID(),
      title: normalizeNonEmpty(input.title, "title"),
      overview: normalizeNonEmpty(input.overview, "overview"),
      trigger,
      workspaceRoot: path.resolve(normalizeNonEmpty(input.workspaceRoot, "workspaceRoot")),
      modelRef: normalizeAutomationModelRef(input.modelRef, "modelRef"),
      ...(effort !== undefined ? { effort } : {}),
      approvalLevel: normalizeApprovalLevel(input.approvalLevel),
      enabled: input.enabled === undefined ? true : requireEnabled(input.enabled),
      createdAtUnixMs: now,
      updatedAtUnixMs: now,
    };
    const file: HostAutomationFile = { version: 1, definition, runs: [] };
    await this.write(definition.id, () => this.saveFile(definition.id, file));
    return { ...definition };
  }

  async update(
    automationId: string,
    patch: ValidatedAutomationUpdateInput,
  ): Promise<AutomationDefinition> {
    return this.mutateFile(automationId, (file) => {
      const now = Date.now();
      if (patch.title !== undefined) {
        file.definition.title = normalizeNonEmpty(patch.title, "title");
      }
      if (patch.overview !== undefined) {
        file.definition.overview = normalizeNonEmpty(patch.overview, "overview");
      }
      if (patch.trigger !== undefined) {
        const trigger = normalizeAutomationTrigger(patch.trigger);
        if (!trigger) {
          throw new Error("Invalid automation trigger.");
        }
        file.definition.trigger = reconcileAutomationTriggerState(file.definition.trigger, trigger);
        delete file.definition.triggerError;
      }
      if (patch.workspaceRoot !== undefined) {
        file.definition.workspaceRoot = path.resolve(
          normalizeNonEmpty(patch.workspaceRoot, "workspaceRoot"),
        );
      }
      if (patch.modelRef !== undefined) {
        file.definition.modelRef = normalizeAutomationModelRef(patch.modelRef, "modelRef");
        delete file.definition.effort;
      }
      if (patch.effort !== undefined) {
        file.definition.effort = normalizeAutomationEffort(patch.effort, "effort");
      }
      if (patch.approvalLevel !== undefined) {
        file.definition.approvalLevel = normalizeApprovalLevel(patch.approvalLevel);
      }
      if (patch.enabled !== undefined) {
        file.definition.enabled = requireEnabled(patch.enabled);
      }
      file.definition.updatedAtUnixMs = now;
      return { ...file.definition };
    });
  }

  async delete(automationId: string): Promise<void> {
    const filePath = automationFilePath(this.spiritDataDir, automationId);
    await this.write(automationId, async () => {
      if (existsSync(filePath)) {
        await unlink(filePath);
      }
    });
  }

  /** Read and flip under the same per-file lock even when two clients toggle concurrently. */
  async toggle(automationId: string, enabled?: boolean): Promise<AutomationDefinition> {
    return this.mutateFile(automationId, ({ definition }) => {
      definition.enabled = enabled === undefined ? !definition.enabled : requireEnabled(enabled);
      definition.updatedAtUnixMs = Date.now();
      return { ...definition };
    });
  }

  /** Only accept a response for the trigger and cursor that were actually polled. */
  async recordPoll(
    expected: AutomationDefinition,
    result: { error?: string; checkpoint?: JsonObject },
  ): Promise<{ definition: AutomationDefinition; changed: boolean } | undefined> {
    const { id } = expected;
    return this.write(id, async () => {
      const file = await this.loadFile(id);
      const current = file?.definition;
      if (
        !file ||
        !current?.enabled ||
        current.trigger.kind === "time" ||
        !isDeepStrictEqual(current.trigger, expected.trigger)
      )
        return undefined;
      const error = result.error?.trim();
      if (
        current.triggerError === error &&
        (!result.checkpoint || isDeepStrictEqual(current.trigger.state, result.checkpoint))
      ) {
        return { definition: current, changed: false };
      }
      if (error) current.triggerError = error;
      else delete current.triggerError;
      if (result.checkpoint) current.trigger.state = result.checkpoint;
      current.updatedAtUnixMs = Date.now();
      await this.saveFile(id, file);
      return { definition: current, changed: true };
    });
  }

  /** Hold the run lease from reservation through the final history write. */
  async startRun(
    expected: AutomationDefinition,
    source: AutomationRunSource,
    signal?: AbortSignal,
  ) {
    const release = await this.tryAcquireRun(expected.id);
    if (!release) return undefined;
    let reservation;
    try {
      reservation = await this.reserveRun(expected, source, signal);
      return reservation && { ...reservation, release };
    } finally {
      if (!reservation) await release();
    }
  }

  private reserveRun(
    expected: AutomationDefinition,
    source: AutomationRunSource,
    signal?: AbortSignal,
  ) {
    const { id } = expected;
    return this.write(id, async () => {
      const file = await this.loadFile(id);
      signal?.throwIfAborted();
      if (!file) return undefined;
      const { definition, runs } = file;
      const { trigger } = definition;
      if (
        source.kind !== "manual" &&
        (!definition.enabled || !isDeepStrictEqual(trigger, expected.trigger))
      )
        return undefined;
      if (source.kind === "manual" && trigger.kind !== "time") {
        throw new Error("This automation requires an event from its trigger provider.");
      }
      if (source.kind === "schedule") {
        if (
          trigger.kind !== "time" ||
          !shouldFireNow(
            trigger.schedule,
            definition.lastFiredAtUnixMs ?? definition.createdAtUnixMs,
            source.now,
          )
        )
          return undefined;
        definition.lastFiredAtUnixMs = source.now;
      } else if (source.kind === "event") {
        if (trigger.kind === "time" || runs.some((run) => run.triggerEventId === source.eventId))
          return undefined;
        trigger.state = source.checkpoint;
        delete definition.triggerError;
      }
      // The lease excludes a live peer. Paused tasks may never get another
      // schedule scan, so recover abandoned work in the same write as its retry.
      failInterruptedRuns(file);
      const run: AutomationRun = {
        id: randomUUID(),
        automationId: id,
        sessionId: randomUUID(),
        status: "running",
        startedAtUnixMs: Date.now(),
        ...(source.kind === "event" ? { triggerEventId: source.eventId } : {}),
      };
      runs.push(run);
      definition.updatedAtUnixMs = run.startedAtUnixMs;
      await this.saveFile(id, file);
      return { definition, run };
    });
  }

  async updateRun(
    automationId: string,
    runId: string,
    patch: Partial<Pick<AutomationRun, "status" | "completedAtUnixMs" | "error" | "sessionId">>,
  ): Promise<AutomationRun> {
    return this.mutateFile(automationId, (file) => {
      const index = file.runs.findIndex((run) => run.id === runId);
      if (index < 0) {
        throw new Error(`Automation run not found: ${runId}`);
      }
      const current = file.runs[index]!;
      const next: AutomationRun = {
        ...current,
        ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.completedAtUnixMs !== undefined
          ? { completedAtUnixMs: patch.completedAtUnixMs }
          : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
      };
      file.runs[index] = next;
      file.definition.updatedAtUnixMs = Date.now();
      return { ...next };
    });
  }

  private async mutateFile<T>(
    automationId: string,
    mutate: (file: HostAutomationFile) => T,
  ): Promise<T> {
    return this.write(automationId, async () => {
      const file = await this.requireFile(automationId);
      const result = mutate(file);
      await this.saveFile(automationId, file);
      return result;
    });
  }

  private async listAutomationFiles(): Promise<string[]> {
    const dirPath = automationsDirPath(this.spiritDataDir);
    if (!existsSync(dirPath)) {
      return [];
    }
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(dirPath, entry.name));
  }

  private async loadFile(automationId: string): Promise<HostAutomationFile | undefined> {
    return this.loadFileAt(automationFilePath(this.spiritDataDir, automationId));
  }

  private async requireFile(automationId: string): Promise<HostAutomationFile> {
    const file = await this.loadFile(automationId);
    if (!file) {
      throw new Error(`Automation not found: ${automationId}`);
    }
    return file;
  }

  private async loadRawRecordAt(filePath: string): Promise<
    | {
        definition: AutomationDefinition;
        record: Record<string, unknown>;
      }
    | undefined
  > {
    const raw = await readFile(filePath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!raw) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const definition = normalizeAutomationDefinition(record.definition);
    if (
      !definition ||
      path.basename(filePath) !== `${definition.id}.json` ||
      !/^[A-Za-z0-9_-]+$/u.test(definition.id)
    ) {
      return undefined;
    }
    return { definition, record };
  }

  /**
   * Lightweight metadata read for `scanSchedule()` and `listSummaries()` that scans `runs` in
   * O(R) without allocating normalized `AutomationRun` copies or sorting the array.
   */
  private async loadFileSummaryAt(filePath: string): Promise<AutomationFileSummary | undefined> {
    const loaded = await this.loadRawRecordAt(filePath);
    if (!loaded) {
      return undefined;
    }
    const { definition, record } = loaded;
    let hasRunning = false;
    let lastRunAtUnixMs: number | undefined;
    if (Array.isArray(record.runs)) {
      for (let index = 0; index < record.runs.length; index += 1) {
        const info = inspectRawAutomationRun(record.runs[index]);
        if (!info) continue;
        if (info.running) {
          hasRunning = true;
        }
        if (lastRunAtUnixMs === undefined || info.startedAtUnixMs > lastRunAtUnixMs) {
          lastRunAtUnixMs = info.startedAtUnixMs;
        }
      }
    }
    return {
      definition,
      hasRunning,
      ...(lastRunAtUnixMs !== undefined ? { lastRunAtUnixMs } : {}),
    };
  }

  private async loadFileAt(filePath: string): Promise<HostAutomationFile | undefined> {
    const loaded = await this.loadRawRecordAt(filePath);
    if (!loaded) {
      return undefined;
    }
    const { definition, record } = loaded;
    return {
      version: 1,
      definition,
      runs: Array.isArray(record.runs)
        ? record.runs
            .map((run) => normalizeAutomationRun(run))
            .filter((run): run is AutomationRun => run !== undefined)
        : [],
    };
  }

  private async saveFile(automationId: string, file: HostAutomationFile): Promise<void> {
    // The temporary file's suffix is not .json, so listAutomationFiles never picks it up.
    await writeJsonAtomic(automationFilePath(this.spiritDataDir, automationId), file);
  }
}

function normalizeAutomationDefinition(value: unknown): AutomationDefinition | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<AutomationDefinition>;
  if (typeof record.id !== "string" || !record.id.trim()) {
    return undefined;
  }
  const trigger = normalizeAutomationTrigger(record.trigger);
  if (!trigger) {
    return undefined;
  }
  if (typeof record.title !== "string" || !record.title.trim()) {
    return undefined;
  }
  if (typeof record.overview !== "string" || !record.overview.trim()) {
    return undefined;
  }
  if (typeof record.workspaceRoot !== "string" || !record.workspaceRoot.trim()) {
    return undefined;
  }
  const modelRef = parseModelRef(record.modelRef);
  if (!modelRef) {
    return undefined;
  }
  const createdAtUnixMs =
    typeof record.createdAtUnixMs === "number" ? record.createdAtUnixMs : Date.now();
  const updatedAtUnixMs =
    typeof record.updatedAtUnixMs === "number" ? record.updatedAtUnixMs : createdAtUnixMs;
  const effort = normalizeEffortToken(record.effort);
  return {
    id: record.id.trim(),
    title: record.title.trim(),
    overview: record.overview.trim(),
    trigger,
    workspaceRoot: path.resolve(record.workspaceRoot.trim()),
    modelRef,
    ...(effort !== undefined ? { effort } : {}),
    approvalLevel: normalizeApprovalLevel(record.approvalLevel),
    enabled: record.enabled !== false,
    createdAtUnixMs,
    updatedAtUnixMs,
    ...(typeof record.lastFiredAtUnixMs === "number"
      ? { lastFiredAtUnixMs: record.lastFiredAtUnixMs }
      : {}),
    ...(typeof record.triggerError === "string" && record.triggerError.trim()
      ? { triggerError: record.triggerError.trim() }
      : {}),
  };
}

function inspectRawAutomationRun(
  value: unknown,
): { startedAtUnixMs: number; running: boolean } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<AutomationRun>;
  if (
    typeof record.id !== "string" ||
    !record.id.trim() ||
    typeof record.automationId !== "string" ||
    !record.automationId.trim() ||
    typeof record.sessionId !== "string" ||
    !record.sessionId.trim()
  ) {
    return undefined;
  }
  if (
    record.status !== "running" &&
    record.status !== "blocked" &&
    record.status !== "completed" &&
    record.status !== "failed"
  ) {
    return undefined;
  }
  if (typeof record.startedAtUnixMs !== "number") {
    return undefined;
  }
  return {
    startedAtUnixMs: record.startedAtUnixMs,
    running: record.status === "running",
  };
}

function normalizeAutomationRun(value: unknown): AutomationRun | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<AutomationRun>;
  if (typeof record.id !== "string" || !record.id.trim()) {
    return undefined;
  }
  if (typeof record.automationId !== "string" || !record.automationId.trim()) {
    return undefined;
  }
  if (typeof record.sessionId !== "string" || !record.sessionId.trim()) {
    return undefined;
  }
  const status =
    record.status === "running" ||
    record.status === "blocked" ||
    record.status === "completed" ||
    record.status === "failed"
      ? record.status
      : undefined;
  if (!status) {
    return undefined;
  }
  if (typeof record.startedAtUnixMs !== "number") {
    return undefined;
  }
  return {
    id: record.id.trim(),
    automationId: record.automationId.trim(),
    sessionId: record.sessionId.trim(),
    status,
    startedAtUnixMs: record.startedAtUnixMs,
    ...(typeof record.triggerEventId === "string" && record.triggerEventId.trim()
      ? { triggerEventId: record.triggerEventId.trim() }
      : {}),
    ...(typeof record.completedAtUnixMs === "number"
      ? { completedAtUnixMs: record.completedAtUnixMs }
      : {}),
    ...(typeof record.error === "string" && record.error.trim()
      ? { error: record.error.trim() }
      : {}),
  };
}

function normalizeAutomationModelRef(value: ModelRef, field: string): ModelRef {
  const modelRef = parseModelRef(value);
  if (!modelRef) {
    throw new Error(`${field} must be a valid modelRef.`);
  }
  return modelRef;
}

function normalizeAutomationEffort(value: unknown, field: string): EffortToken {
  const effort = normalizeEffortToken(value);
  if (!effort) {
    throw new Error(`${field} must be a valid effort token.`);
  }
  return effort;
}

function requireEnabled(enabled: boolean): boolean {
  if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean.");
  return enabled;
}

function normalizeNonEmpty(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    throw new Error(`${field} must be a non-empty string.`);
  }
  return trimmed;
}

function floorToMinute(ms: number): number {
  const date = new Date(ms);
  date.setSeconds(0, 0);
  return date.getTime();
}
