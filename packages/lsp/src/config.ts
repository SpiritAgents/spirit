// TODO: allow the settings page / SPIRIT_LSP_* env vars to override the server launch command.

export const DEFAULT_LSP_INITIALIZE_TIMEOUT_MS = 15_000;

export interface LspTimingConfig {
  diagnosticsWaitMs: number;
  writeAppendDiagnosticsWaitMs: number;
  syncDebounceMs: number;
  initializeTimeoutMs?: number;
}

export const DEFAULT_LSP_TIMING: LspTimingConfig = {
  diagnosticsWaitMs: 4_000,
  // Appends after a write must wait for publishDiagnostics; 1.5s often returned no results in practice, so this is aligned to 4s with the agent-initiated get_diagnostics
  writeAppendDiagnosticsWaitMs: 4_000,
  syncDebounceMs: 300,
  initializeTimeoutMs: DEFAULT_LSP_INITIALIZE_TIMEOUT_MS,
};
