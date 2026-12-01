import type { CodeModeExecutionError, CodeModeLogEntry, CodeModeToolDescriptor } from "./types.js";

export interface SandboxWorkerInitData {
  code: string;
  tools: CodeModeToolDescriptor[];
  memoryLimitBytes: number;
  maxToolCalls: number;
  maxLogEntries: number;
  maxBoundaryPayloadBytes: number;
  interruptBuffer: SharedArrayBuffer;
}

export type WorkerToHostMessage =
  | {
      type: "tool-call";
      callId: number;
      canonicalName: string;
      jsPath: string;
      argsJson: string;
    }
  | {
      type: "log";
      entry: CodeModeLogEntry;
    }
  | {
      type: "cancel-pending-calls";
      callIds: number[];
    }
  | {
      type: "done";
      ok: boolean;
      valueJson?: string;
      hasValue: boolean;
      error?: CodeModeExecutionError;
      logs: CodeModeLogEntry[];
      warnings: string[];
    };

export type HostToWorkerMessage = {
  type: "tool-result";
  callId: number;
  ok: boolean;
  valueJson?: string;
  error?: string;
};
