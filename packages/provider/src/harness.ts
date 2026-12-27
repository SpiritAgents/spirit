import type { EffectiveModelKnobs } from "./profile.js";
import type { JsonValue, ProviderUsage } from "./types.js";

/** A host grant for this session only. Never include these addresses or headers in model history. */
export interface HarnessMcpServer {
  name: string;
  url: string;
  headers: Record<string, string>;
}

export type HarnessOperation =
  | {
      kind: "shell";
      command: string;
      cwd: string;
      reason?: string;
      terminal?: string;
      unsandboxed?: boolean;
    }
  | { kind: "read_file"; path: string; offset?: number; limit?: number; rangeLabel?: string }
  | { kind: "ls"; path: string }
  | {
      kind: "edit_file" | "create_file" | "delete_file";
      path: string;
      original?: string;
      modified?: string;
      edits?: ReadonlyArray<{ original: string; modified: string }>;
    }
  | { kind: "web_fetch"; url: string }
  | {
      kind: "external";
      title: string;
      /** Key in this provider's builtinTools. Presentation only, never an authorization scope. */
      builtinTool?: string;
      detail?: string;
      /** Match a host-bridged MCP call for display only. Never grants permission. */
      mcp?: { server: string; tool: string };
    };

export interface HarnessTool {
  id: string;
  name: string;
  operation: HarnessOperation;
  input?: JsonValue;
}

export type HarnessEvent =
  | { type: "session-title"; title: string }
  | { type: "plan"; entries: { title: string; status: "pending" | "in_progress" | "completed" }[] }
  | { type: "text-delta" | "reasoning-delta"; delta: string }
  | {
      type: "tool";
      tool: HarnessTool;
      phase: "start" | "update" | "done" | "error";
      output?: JsonValue;
    }
  | {
      type: "usage";
      usage: ProviderUsage & {
        totalTokens?: number;
        contextWindow?: { used: number; size: number };
      };
    };

export type AskQuestionsOption = {
  id: string;
  label: string;
  summary?: string;
};

export type AskQuestionsQuestion = {
  id: string;
  title: string;
  allowMultiple?: boolean;
  /** False for closed choices that cannot carry an additional free-text answer. */
  allowCustomText?: boolean;
  options?: AskQuestionsOption[];
};

export type AskQuestionsRequest = {
  title?: string;
  questions: AskQuestionsQuestion[];
};

export type AskQuestionsAnswer = {
  questionId: string;
  selectedOptionIds: string[];
  customText?: string;
};

export type AskQuestionsResult =
  | { status: "skipped" }
  | { status: "answered"; answers: AskQuestionsAnswer[] };

export interface HarnessTurnRequest {
  threadId: string;
  cwd: string;
  model: string;
  knobs: EffectiveModelKnobs;
  /** Previously committed native session. If it cannot resume, use history instead of delta. */
  resume?: { sessionId: string; delta: string };
  getHistory(): string;
  /** Current user request, always separate from quoted historical activity. */
  prompt: string;
  images: readonly string[];
  audio?: readonly string[];
  systemPrompt: string;
  /** Ends when the host releases this runtime, including on model changes. */
  lifetime: AbortSignal;
  mcpServers: readonly HarnessMcpServer[];
  signal: AbortSignal;
  emit(event: HarnessEvent): void;
  askQuestions?(questions: AskQuestionsRequest, toolCallId?: string): Promise<AskQuestionsResult>;
  requestPermission(tool: HarnessTool): Promise<"allow" | "deny" | "cancelled">;
}

export interface HarnessTurnResult {
  suggestion?: string | null;
  sessionId?: string;
  stopReason: "end_turn" | "cancelled" | "refusal" | "max_tokens" | "max_turn_requests";
}

/** Runs an entire agent turn. Native tools are executed exclusively by the provider. */
export interface ProviderHarnessCapability {
  runTurn(request: HarnessTurnRequest): Promise<HarnessTurnResult>;
}
