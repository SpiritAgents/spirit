export interface EvalModelPricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  longContextThreshold?: number;
  longContextInput?: number;
  longContextOutput?: number;
  longContextCacheRead?: number;
}

export interface EvalModelSpec {
  id: string;
  modelName?: string;
  providerId: string;
  apiKeyEnv: string;
  defaultSelected?: boolean;
  label: string;
  shortLabel: string;
  effort?: string;
  color: string;
  pricing?: EvalModelPricing;
}

export interface EvalRoundUsage {
  cacheWriteTokens?: number;
  round: number;
  atMs: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  costUsd: number;
}

export interface EvalReasoningSegment {
  atMs: number;
  placement: string;
  text: string;
  chars: number;
}

export type EvalToolErrorCategory =
  | "js-syntax"
  | "js-runtime"
  | "timeout"
  | "oom"
  | "edit-mismatch"
  | "unknown-tool"
  | "tool-error";

export interface EvalTimelineToolStartEvent {
  atMs: number;
  kind: "tool-start";
  toolCallId: string;
  toolName: string;
  isInnerCall: boolean;
  parentToolCallId?: string;
}

export interface EvalTimelineToolFinishEvent {
  atMs: number;
  kind: "tool-finish";
  toolCallId: string;
  toolName: string;
  isInnerCall: boolean;
  parentToolCallId?: string;
  targetTool?: string;
  durationMs: number;
  failed: boolean;
  errorCategory?: EvalToolErrorCategory;
  outputChars: number;
  outputPreview: string;
  codeChars?: number;
  usedDescribe?: boolean;
  usedPromiseAll?: boolean;
}

export interface EvalTimelineRetryEvent {
  atMs: number;
  kind: "llm-retry";
  attempt: number;
  error: string;
}

export type EvalTimelineEvent =
  | EvalTimelineToolStartEvent
  | EvalTimelineToolFinishEvent
  | EvalTimelineRetryEvent;

export interface EvalCheckResult {
  id: string;
  passed: boolean;
  points: number;
  maxPoints: number;
  detail: string;
}

export interface EvalGradingResult {
  score: number;
  maxScore: number;
  passed: boolean;
  checks: EvalCheckResult[];
}

export interface EvalDreamScope {
  workspaceRoot: string;
  gitBranch: string;
}

export interface EvalDreamSourceSession {
  sessionId: string;
  displayName: string;
  savedAtUnixMs: number;
}

export interface EvalScenarioSetupContext {
  dataDir: string;
  stateDir: string;
  dreamScope?: EvalDreamScope;
}

export interface EvalPrediction {
  outcome: string;
  suggestion: string | null;
  durationMs: number;
  usage?: EvalRoundUsage;
  source: "completed" | "cancelled" | "failed" | "compacted" | "background";
}

export interface EvalScenarioEvaluateContext {
  prediction?: EvalPrediction;
  dataDir: string;
  stateDir: string;
  dreamScope?: EvalDreamScope;
  timeline: EvalTimelineEvent[];
  assistantText: string;
  runStatus: "completed" | "failed";
}

export interface EvalScenario {
  predictionSource?: EvalPrediction["source"];
  id: string;
  title: string;
  category: string;
  defaultSelected?: boolean;
  enableProviderTools?: boolean;
  sessionKind?: "dream-collector";
  dreamBranch?: string;
  dreamSourceSession?: EvalDreamSourceSession;
  mcpNamespaces: string[];
  userPrompt: string;
  setupWorkspace: (
    workspaceDir: string,
    mcpStatePath: string,
    context: EvalScenarioSetupContext,
  ) => Promise<void>;
  evaluate: (
    workspaceDir: string,
    mcpStatePath: string,
    context: EvalScenarioEvaluateContext,
  ) => Promise<EvalGradingResult>;
}

export interface EvalCellMetrics {
  durationMs: number;
  ttftMs: number | null;
  llmRounds: number;
  executeCalls: number;
  innerToolCalls: number;
  toolCalls: number;
  failedToolCalls: number;
  failedExecuteCalls: number;
  failedInnerToolCalls: number;
  syntaxErrors: number;
  runtimeErrors: number;
  editMismatchErrors: number;
  discoveryCalls: number;
  concurrentCodeCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  reasoningSegmentsCount: number;
  reasoningChars: number;
  costUsd: number;
}

export interface EvalGitMetadata {
  commit?: string;
  branch?: string;
  dirty?: boolean;
}

export interface EvalCellArtifact {
  prediction?: EvalPrediction;
  cellId: string;
  runIndex?: number;
  modelId: string;
  modelName: string;
  modelLabel: string;
  providerId: string;
  providerToolsEnabled: boolean;
  effort: string | null;
  scenarioId: string;
  scenarioCategory: string;
  status: "completed" | "failed";
  error?: string;
  score: number;
  maxScore: number;
  passed: boolean;
  checks: EvalCheckResult[];
  metrics: EvalCellMetrics;
  roundUsages: EvalRoundUsage[];
  timeline: EvalTimelineEvent[];
  reasoningSegments: EvalReasoningSegment[];
  assistantText: string;
  git?: EvalGitMetadata;
}

export interface EvalGroupStats {
  count: number;
  avgScore: number;
  passRate: number;
  avgDurationSec: number;
  avgRounds: number;
  avgExecuteCalls: number;
  avgToolCalls: number;
  avgFailedTools: number;
  failedToolCalls: number;
  syntaxErrors: number;
  runtimeErrors: number;
  editMismatchErrors: number;
  totalCostUsd: number;
  avgCostUsd: number;
  avgInputTokens: number;
  avgCachedInputTokens: number;
  avgOutputTokens: number;
  avgReasoningTokens: number;
  avgReasoningChars: number;
}

export interface EvalModelSummaryMeta {
  id: string;
  label: string;
  shortLabel: string;
  effort: string | null;
  color: string;
}

export interface EvalScenarioSummaryMeta {
  id: string;
  category: string;
}

export interface EvalRunSummary {
  totalRuns: number;
  totalCostUsd: number;
  models: EvalModelSummaryMeta[];
  scenarios: EvalScenarioSummaryMeta[];
  overall: EvalGroupStats;
  byModel: Record<string, EvalModelSummaryMeta & EvalGroupStats>;
  byScenario: Record<string, { category: string } & EvalGroupStats>;
}

export interface EvalDiffDelta {
  avgScoreDelta: number;
  passRateDelta: number;
  avgDurationSecDelta: number;
  avgRoundsDelta: number;
  avgExecuteCallsDelta: number;
  avgToolCallsDelta: number;
  avgFailedToolsDelta: number;
  failedToolCallsDelta: number;
  totalCostUsdDelta: number;
  avgCostUsdDelta: number;
}

export interface EvalDiffCellEntry {
  key: string;
  modelId: string;
  modelLabel: string;
  scenarioId: string;
  baselineScore: number | null;
  candidateScore: number | null;
  scoreDelta: number | null;
  baselinePassRate: number | null;
  candidatePassRate: number | null;
  baselineDurationSec: number | null;
  candidateDurationSec: number | null;
  baselineRounds: number | null;
  candidateRounds: number | null;
  baselineCostUsd: number | null;
  candidateCostUsd: number | null;
  classification:
    | "improved"
    | "regressed"
    | "unchanged"
    | "unaligned"
    | "baseline-only"
    | "candidate-only";
}

export interface EvalDiffSummary {
  baselineLabel: string;
  candidateLabel: string;
  baselineDir: string;
  candidateDir: string;
  baselineRuns: number;
  candidateRuns: number;
  matchedPairs: number;
  improvedCount: number;
  regressedCount: number;
  unchangedCount: number;
  overall: {
    baseline: EvalGroupStats | null;
    candidate: EvalGroupStats | null;
    delta: EvalDiffDelta | null;
  };
  models: EvalModelSummaryMeta[];
  scenarios: EvalScenarioSummaryMeta[];
  byModel: Record<
    string,
    {
      meta: EvalModelSummaryMeta;
      baseline: EvalGroupStats | null;
      candidate: EvalGroupStats | null;
      delta: EvalDiffDelta | null;
    }
  >;
  byScenario: Record<
    string,
    {
      category: string;
      baseline: EvalGroupStats | null;
      candidate: EvalGroupStats | null;
      delta: EvalDiffDelta | null;
    }
  >;
  cells: EvalDiffCellEntry[];
}
