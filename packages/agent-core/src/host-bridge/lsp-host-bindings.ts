import type { JsonValue, ToolExecutionOutput } from "../ports.js";
import type { LspReadyProviderSummary } from "../lsp/tool-definitions.js";
import type { LspDiagnostic } from "../lsp/types.js";

export interface LspHostServiceInstance {
  readonly enabled: boolean;
  readonly workspaceRoot: string;
  probe(): Promise<boolean>;
  dispose(): Promise<void>;
  syncFromRecordedChange(change: unknown): Promise<void>;
  hasReadyProviderForPath(resolvedPath: string): boolean;
  getDiagnosticsForPath(
    path: string,
    waitMs?: number,
  ): Promise<{ relativePath: string; diagnostics: LspDiagnostic[]; formatted: string }>;
  readyProvidersForToolDefinitions(): readonly LspReadyProviderSummary[];
}

export interface LspHostBindings {
  LspService: new (workspaceRoot: string) => LspHostServiceInstance;
  appendLspDiagnosticsAfterWriteIfNeeded: (
    lsp: LspHostServiceInstance | undefined,
    request: JsonValue,
    output: ToolExecutionOutput,
  ) => Promise<ToolExecutionOutput>;
}
