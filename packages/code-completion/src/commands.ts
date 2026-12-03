import { CodeCompletionService } from "./service.js";
import type { CodeCompletionResult } from "./core/types.js";
import type { LlmCodeCompletionDependencies } from "./llm-source.js";

import type {
  RecordCodeCompletionFileStateRequest,
  RequestCodeCompletionRequest,
} from "@spiritagent/api/types";

const servicesByWorkspaceRoot = new Map<string, CodeCompletionService>();
const abortControllersByWorkspaceRoot = new Map<string, AbortController>();

export interface CodeCompletionCommandContext {
  workspaceRoot: string;
  config: {
    agents: { codeCompletion: { enabled: boolean } };
  };
  /** Host-injected provider jsonSchema capability resolver (typically backed by Daemon RPC). */
  resolveCodeCompletionProvider: () => Promise<LlmCodeCompletionDependencies | undefined>;
}

function codeCompletionEnabled(config: CodeCompletionCommandContext["config"]): boolean {
  return config.agents.codeCompletion.enabled;
}

function getService(workspaceRoot: string): CodeCompletionService {
  const existing = servicesByWorkspaceRoot.get(workspaceRoot);
  if (existing) {
    return existing;
  }
  const created = new CodeCompletionService();
  servicesByWorkspaceRoot.set(workspaceRoot, created);
  return created;
}

export function clearCodeCompletionStateForWorkspace(workspaceRoot: string): void {
  servicesByWorkspaceRoot.delete(workspaceRoot);
  abortControllersByWorkspaceRoot.get(workspaceRoot)?.abort();
  abortControllersByWorkspaceRoot.delete(workspaceRoot);
}

function beginCompletionRequest(workspaceRoot: string): AbortSignal {
  abortControllersByWorkspaceRoot.get(workspaceRoot)?.abort();
  const controller = new AbortController();
  abortControllersByWorkspaceRoot.set(workspaceRoot, controller);
  return controller.signal;
}

function endCompletionRequest(workspaceRoot: string, signal: AbortSignal): void {
  const active = abortControllersByWorkspaceRoot.get(workspaceRoot);
  if (active?.signal === signal) {
    abortControllersByWorkspaceRoot.delete(workspaceRoot);
  }
}

export function abortCodeCompletionCommand(workspaceRoot: string): void {
  abortControllersByWorkspaceRoot.get(workspaceRoot)?.abort();
  abortControllersByWorkspaceRoot.delete(workspaceRoot);
}

export async function requestCodeCompletionCommand(
  context: CodeCompletionCommandContext,
  request: RequestCodeCompletionRequest,
): Promise<CodeCompletionResult> {
  if (!codeCompletionEnabled(context.config)) {
    return { operations: [] };
  }

  const signal = beginCompletionRequest(context.workspaceRoot);
  try {
    const provider = await context.resolveCodeCompletionProvider();
    if (!provider) {
      return { operations: [] };
    }

    const service = getService(context.workspaceRoot);
    const result = await service.request(
      {
        workspaceRoot: context.workspaceRoot,
        relativePath: request.relativePath,
        languageId: request.languageId,
        documentText: request.documentText,
        cursorLine: request.cursorLine,
        cursorColumn: request.cursorColumn,
        signal,
      },
      provider,
    );

    return result ?? { operations: [] };
  } catch (error) {
    if (signal.aborted) {
      return { operations: [] };
    }
    console.warn("[code-completion] request failed:", error);
    return { operations: [] };
  } finally {
    endCompletionRequest(context.workspaceRoot, signal);
  }
}

export function recordCodeCompletionFileStateCommand(
  context: CodeCompletionCommandContext,
  request: RecordCodeCompletionFileStateRequest,
): void {
  if (!codeCompletionEnabled(context.config)) {
    return;
  }
  getService(context.workspaceRoot).recordFileState({
    relativePath: request.relativePath,
    baselineText: request.baselineText,
    currentText: request.currentText,
  });
}

export function resetCodeCompletionJournalCommand(context: CodeCompletionCommandContext): void {
  getService(context.workspaceRoot).clearJournal();
}
