export const DEFAULT_LSP_INITIALIZE_TIMEOUT_MS = 15_000;

export interface LspTimingConfig {
  diagnosticsWaitMs: number;
  writeAppendDiagnosticsWaitMs: number;
  syncDebounceMs: number;
  initializeTimeoutMs?: number;
}

export const DEFAULT_LSP_TIMING: LspTimingConfig = {
  diagnosticsWaitMs: 4_000,
  // Wait for publishDiagnostics before appending results to a write.
  writeAppendDiagnosticsWaitMs: 4_000,
  syncDebounceMs: 300,
  initializeTimeoutMs: DEFAULT_LSP_INITIALIZE_TIMEOUT_MS,
};
