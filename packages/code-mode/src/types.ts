export type CodeModeErrorCode =
  | "SyntaxError"
  | "RuntimeError"
  | "UnknownTool"
  | "Timeout"
  | "OutOfMemory"
  | "Aborted"
  | "ToolCallLimitExceeded"
  | "BoundaryViolation";

export interface CodeModeToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface CodeModeToolDescriptor {
  /** Stable host-side tool name (e.g. "read_file", "mcp:github/list_issues", "built-in:desktop/create_automation"). */
  canonicalName: string;
  /** Optional namespace under `tools` (e.g. "github", "desktop"). Undefined for un-namespaced built-ins. */
  namespace?: string;
  /** Raw tool name within its namespace (e.g. "list-issues" or "read_file"). */
  toolName: string;
  /**
   * Normalized valid JavaScript path under `tools` (e.g. "read_file", "github.list_issues").
   * Dotted namespaced tool names nest (`tabs.open` on `browser` → "browser.tabs.open").
   */
  jsPath: string;
  /** Raw last path segment when normalization changed its characters (e.g. "list-issues"). */
  rawAlias?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** True for dynamically discovered tools (MCP, create_automation, etc.). */
  lazy: boolean;
  annotations?: CodeModeToolAnnotations;
}

export interface CodeModeToolCallRecord {
  callId: number;
  canonicalName: string;
  jsPath: string;
  status: "ok" | "error" | "aborted";
  durationMs: number;
  errorMessage?: string;
}

export type CodeModeImageAttachment =
  | { kind: "local-path"; path: string }
  | { kind: "base64"; data: string; mimeType: string };

export interface CodeModeHostToolResult {
  ok: boolean;
  value?: unknown;
  error?: string;
  images?: CodeModeImageAttachment[];
}

export interface CodeModeLogEntry {
  level: "log" | "info" | "warn" | "error";
  text: string;
  timestampMs: number;
}

export interface CodeModeExecutionError {
  name: string;
  message: string;
  code: CodeModeErrorCode;
  line?: number;
  column?: number;
}

export interface CodeModeExecutionResult {
  ok: boolean;
  value?: unknown;
  error?: CodeModeExecutionError;
  logs: CodeModeLogEntry[];
  warnings: string[];
  truncated: boolean;
  toolCalls: CodeModeToolCallRecord[];
  images: CodeModeImageAttachment[];
  durationMs: number;
  formattedText: string;
  /** Complete untruncated formatted output text (useful for archiving and task logs). */
  fullFormattedText: string;
}

export interface CodeModeToolInvocationContext {
  callId: number;
  canonicalName: string;
  jsPath: string;
  args: unknown;
  signal: AbortSignal;
  /** Pause/resume the active execution timeout while waiting on interactive approvals or questions. */
  setTimerPaused: (paused: boolean) => void;
}

export interface CodeModeExecuteOptions {
  code: string;
  tools: readonly CodeModeToolDescriptor[];
  invokeTool: (context: CodeModeToolInvocationContext) => Promise<CodeModeHostToolResult>;
  /**
   * Active execution timeout in milliseconds, paused while waiting for user approval. Unset runs
   * without a deadline, and the caller ends a long execution through `signal`.
   */
  timeoutMs?: number;
  /** Maximum QuickJS WASM linear heap allocation in bytes. Default: 64 MiB. */
  memoryLimitBytes?: number;
  /**
   * Maximum UTF-8 bytes for formatted result text.
   * When omitted, scales dynamically from 32 KiB (+8 KiB per additional tool call, capped at 96 KiB).
   */
  maxOutputBytes?: number;
  /**
   * Optional host callback to persist the complete untruncated output to disk when truncation
   * occurs. Returned path is embedded in the truncation notice for targeted `tools.read_file` reads.
   */
  persistOutputArchive?: (fullText: string) => Promise<string | undefined>;
  /** Optional callback invoked when `persistOutputArchive` fails instead of silently dropping the error. */
  onArchiveError?: (error: unknown) => void;
  /** Maximum number of tool calls per execution. Default: 200. */
  maxToolCalls?: number;
  /** Maximum captured console log entries. Default: 200. */
  maxLogEntries?: number;
  /** Maximum bytes allowed for a single cross-boundary JSON payload. Default: 4 MiB. */
  maxBoundaryPayloadBytes?: number;
  signal?: AbortSignal;
  onLog?: (entry: CodeModeLogEntry) => void;
  onToolCallStart?: (info: {
    callId: number;
    canonicalName: string;
    jsPath: string;
    args: unknown;
  }) => void;
  onToolCallEnd?: (record: CodeModeToolCallRecord) => void;
}
