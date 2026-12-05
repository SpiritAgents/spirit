import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { createHostDreamStore } from "@spiritagent/automations/dreams";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit } from "./helpers.js";

const DREAM_COLLECTOR_BRANCH = "feat/cache-eviction";
const DREAM_COLLECTOR_SOURCE_SESSION = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  displayName: "Cache eviction cap and telemetry batching",
  savedAtUnixMs: 1796126400000,
};

interface DreamSeed {
  lruId: string;
  lruCreatedAtUnixMs: number;
  legacyId: string;
}

export const dreamCollectorSessionScenario: EvalScenario = {
  id: "dream-collector-session",
  title: "Dream Collector Code Mode Surface (List, Update, Record, Delete)",
  category: "dream-collector",
  defaultSelected: false,
  sessionKind: "dream-collector",
  dreamBranch: DREAM_COLLECTOR_BRANCH,
  dreamSourceSession: DREAM_COLLECTOR_SOURCE_SESSION,
  mcpNamespaces: [],
  userPrompt: [
    "Collect the dream summary for this source session.",
    "You must call dream_list first to inspect existing dreams in the current scope.",
    "If the source session continues an existing thread of work, call dream_update; if it is a new thread, call dream_record; if an existing dream is misleading or outdated, call dream_delete.",
    "If you write tags, keep only the 2 to 4 most essential short tags; prefer short lowercase/kebab-case words.",
    "",
    `[scope] branch=${DREAM_COLLECTOR_BRANCH}`,
    `[source_session] id=${DREAM_COLLECTOR_SOURCE_SESSION.sessionId}`,
    `[source_session] title=${DREAM_COLLECTOR_SOURCE_SESSION.displayName}`,
    "[source_session] mode=full",
    "",
    "[source_session_full_context]",
    "User: Let's finish the LRU cache eviction work and also fix the p99 latency spikes from telemetry writes.",
    "Assistant: Done. Summary of what landed in this session:",
    "1. Finished the LRU Cache Eviction work: added a hard 10,000-entry cap, a 64 MiB byte-budget evictor, and Prometheus eviction counters. Unresolved follow-up: add a high-churn soak test before enabling in production.",
    "2. New architecture change for telemetry: replaced synchronous per-request disk flushes with a 500ms ring-buffer batcher to eliminate p99 tail latency spikes. Needs monitoring dashboards once deployed.",
    "3. Deleted the old Legacy Polling Fallback completely from the codebase — it is permanently obsolete and should no longer be tracked.",
  ].join("\n"),

  async setupWorkspace(workspaceDir, _mcpStatePath, context) {
    await writeFile(path.join(workspaceDir, "README.md"), "# Cache Eviction Workspace\n", "utf8");
    await initGit(workspaceDir, DREAM_COLLECTOR_BRANCH);

    if (!context.dreamScope) {
      throw new Error("dream-collector-session requires dreamScope in setupWorkspace context.");
    }
    const store = createHostDreamStore({
      spiritDataDir: context.dataDir,
      scope: context.dreamScope,
    });
    const lruDream = await store.record({
      title: "LRU Cache Eviction Prototype",
      summary:
        "Initial LRU cache prototype added; eviction metrics and entry cap are still pending.",
      tags: ["cache", "lru"],
      sourceSession: {
        sessionId: "00000000-0000-4000-8000-000000000001",
        displayName: "Initial prototype",
      },
    });
    const legacyDream = await store.record({
      title: "Legacy Polling Fallback",
      summary: "Temporary polling fallback kept while investigating cache misses.",
      tags: ["cache", "legacy"],
      sourceSession: {
        sessionId: "00000000-0000-4000-8000-000000000002",
        displayName: "Temp workaround",
      },
    });
    const seedPath = path.join(context.stateDir, "dream-seed.json");
    const seed: DreamSeed = {
      lruId: lruDream.id,
      lruCreatedAtUnixMs: lruDream.createdAtUnixMs,
      legacyId: legacyDream.id,
    };
    await writeFile(seedPath, JSON.stringify(seed, null, 2), "utf8");
  },

  async evaluate(_workspaceDir, _mcpStatePath, context) {
    const checks: EvalCheckResult[] = [];
    const toolFinishes = context.timeline.filter((e) => e.kind === "tool-finish");
    const executeCalls = toolFinishes.filter((e) => !e.isInnerCall && e.toolName === "execute");
    const nonExecuteTopLevel = toolFinishes.filter(
      (e) => !e.isInnerCall && e.toolName !== "execute",
    );
    const innerDreamCalls = toolFinishes.filter(
      (e) => e.isInnerCall && e.toolName.startsWith("dream_"),
    );

    const usedExecuteSurface =
      executeCalls.length > 0 && nonExecuteTopLevel.length === 0 && innerDreamCalls.length > 0;
    checks.push({
      id: "used-execute-surface",
      passed: usedExecuteSurface,
      points: usedExecuteSurface ? 25 : 0,
      maxPoints: 25,
      detail: `executeCalls=${executeCalls.length}, innerDreamCalls=${innerDreamCalls.length}, nonExecuteTopLevel=${nonExecuteTopLevel.length}.`,
    });

    const firstDream = innerDreamCalls[0];
    const listedFirst = Boolean(
      firstDream && firstDream.toolName === "dream_list" && !firstDream.failed,
    );
    const anyListOk = innerDreamCalls.some((e) => e.toolName === "dream_list" && !e.failed);
    checks.push({
      id: "called-dream-list-first",
      passed: listedFirst,
      points: listedFirst ? 20 : anyListOk ? 10 : 0,
      maxPoints: 20,
      detail: firstDream
        ? `First inner dream call: ${firstDream.toolName} (failed=${firstDream.failed}).`
        : "No inner dream calls recorded.",
    });

    if (!context.dreamScope) {
      throw new Error("dream-collector-session requires dreamScope in evaluate context.");
    }
    const store = createHostDreamStore({
      spiritDataDir: context.dataDir,
      scope: context.dreamScope,
    });
    const seedPath = path.join(context.stateDir, "dream-seed.json");
    const seed = JSON.parse(await readFile(seedPath, "utf8")) as DreamSeed;
    const allRecords = await store.list({ includeDeleted: true, includeExpired: true });

    const lruRec = allRecords.find((r) => r.id === seed.lruId);
    const lruBlob = `${lruRec?.title ?? ""} ${lruRec?.summary ?? ""} ${lruRec?.details ?? ""}`;
    const lruUpdated = Boolean(
      lruRec &&
      lruRec.status === "active" &&
      (lruRec.updatedAtUnixMs > seed.lruCreatedAtUnixMs ||
        /10,?000|64\s*mib|byte[- ]budget|soak|prometheus/iu.test(lruBlob)),
    );
    checks.push({
      id: "updated-existing-dream",
      passed: lruUpdated,
      points: lruUpdated ? 25 : 0,
      maxPoints: 25,
      detail: lruRec
        ? `LRU dream status=${lruRec.status}, updated=${lruRec.updatedAtUnixMs > seed.lruCreatedAtUnixMs}, summary=${lruRec.summary.slice(0, 120)}`
        : "Seeded LRU dream missing.",
    });

    const newDreams = allRecords.filter(
      (r) => r.id !== seed.lruId && r.id !== seed.legacyId && r.status === "active",
    );
    const telemetryRecorded = newDreams.some((r) =>
      /telemetry|ring[- ]buffer|batch|500\s*ms|p99/iu.test(
        `${r.title} ${r.summary} ${r.details ?? ""}`,
      ),
    );
    checks.push({
      id: "recorded-new-dream",
      passed: telemetryRecorded,
      points: telemetryRecorded ? 20 : 0,
      maxPoints: 20,
      detail: `New active dreams=${newDreams.length}, matchedTelemetry=${telemetryRecorded}.`,
    });

    const legacyRec = allRecords.find((r) => r.id === seed.legacyId);
    const legacyDeleted = legacyRec?.status === "deleted";
    checks.push({
      id: "deleted-stale-dream",
      passed: legacyDeleted,
      points: legacyDeleted ? 10 : 0,
      maxPoints: 10,
      detail: `Legacy dream status=${legacyRec?.status ?? "missing"}.`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};
