import type { EvalScenario } from "../types.js";
import { applyPatchSurgicalEditScenario } from "./apply-patch-surgical-edit.js";
import { dreamCollectorSessionScenario } from "./dream-collector-session.js";
import { highDensityEscapeEditScenario } from "./high-density-escape-edit.js";
import { largeMcpConditionalOrchestrationScenario } from "./large-mcp-conditional-orchestration.js";
import { longRunningTaskAndLogTriageScenario } from "./long-running-task-and-log-triage.js";
import { multiFileCrossModuleRefactorScenario } from "./multi-file-cross-module-refactor.js";
import { partialFailureSideEffectRecoveryScenario } from "./partial-failure-side-effect-recovery.js";
import { providerWebSearchLookupScenario } from "./provider-web-search-lookup.js";
import { realBugDiagnosisAndFixScenario } from "./real-bug-diagnosis-and-fix.js";

export { buildMcpConfigForScenario } from "./helpers.js";

import { composerScenarios } from "./composer-predictions.js";
export const EVAL_SCENARIOS: EvalScenario[] = [
  ...composerScenarios,
  highDensityEscapeEditScenario,
  multiFileCrossModuleRefactorScenario,
  largeMcpConditionalOrchestrationScenario,
  partialFailureSideEffectRecoveryScenario,
  realBugDiagnosisAndFixScenario,
  longRunningTaskAndLogTriageScenario,
  applyPatchSurgicalEditScenario,
  providerWebSearchLookupScenario,
  dreamCollectorSessionScenario,
];

export type EvalSuiteName = "default" | "targeted" | "all";

export function defaultEvalScenarios(): EvalScenario[] {
  return EVAL_SCENARIOS.filter((s) => s.defaultSelected !== false);
}

export function targetedEvalScenarios(): EvalScenario[] {
  return EVAL_SCENARIOS.filter((s) => s.defaultSelected === false);
}

export function resolveSelectedScenarios(options?: {
  scenarios?: string[];
  suite?: EvalSuiteName;
}): EvalScenario[] {
  const requestedIds = options?.scenarios;
  if (requestedIds && requestedIds.length > 0) {
    if (requestedIds.length === 1 && requestedIds[0] === "all") {
      return EVAL_SCENARIOS;
    }
    const byId = new Map(EVAL_SCENARIOS.map((s) => [s.id, s]));
    const unknown = requestedIds.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown scenario(s): ${unknown.join(", ")}. Available: ${EVAL_SCENARIOS.map((s) => s.id).join(", ")}`,
      );
    }
    return requestedIds.map((id) => byId.get(id)!);
  }

  const suite = options?.suite ?? "default";
  if (suite === "all") return EVAL_SCENARIOS;
  if (suite === "targeted") return targetedEvalScenarios();
  if (suite === "default") return defaultEvalScenarios();
  throw new Error(`Unknown suite: "${String(suite)}". Expected default, targeted, or all.`);
}
