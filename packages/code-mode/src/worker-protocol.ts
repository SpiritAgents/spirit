import type { MessagePort } from "node:worker_threads";

import type { CodeModeExecutionError, CodeModeLogEntry } from "./types.js";

/** Control Int32Array slot indices inside the shared worker control buffer. */
export const WORKER_CONTROL_INTERRUPT_SLOT = 0;
export const WORKER_CONTROL_DESCRIBE_SLOT = 1;
export const WORKER_CONTROL_INT32_SLOTS = 2;

export const DESCRIBE_STATE_WAITING = 0;
export const DESCRIBE_STATE_READY = 1;
export const DESCRIBE_STATE_CANCELLED = 2;

export const MAX_DESCRIBE_REQUEST_BYTES = 64 * 1024;
export const MAX_DESCRIBE_TARGETS = 64;

export interface SandboxWorkerBootstrapData {
  quickjsModule: WebAssembly.Module;
  urlExtensionModule: WebAssembly.Module;
  encodingExtensionModule: WebAssembly.Module;
  controlBuffer: SharedArrayBuffer;
  describePort: MessagePort;
}

export interface DescribeResponseMessage {
  runId: number;
  requestId: number;
  ok: boolean;
  output?: string;
  error?: string;
}

export type WorkerToHostMessage =
  | {
      type: "tool-call";
      runId: number;
      callId: number;
      canonicalName: string;
      jsPath: string;
      argsJson: string;
    }
  | {
      type: "describe-request";
      runId: number;
      requestId: number;
      targetJson: string;
    }
  | {
      type: "log";
      runId: number;
      entry: CodeModeLogEntry;
    }
  | {
      type: "cancel-pending-calls";
      runId: number;
      callIds: number[];
    }
  | {
      type: "done";
      runId: number;
      ok: boolean;
      valueJson?: string;
      hasValue: boolean;
      error?: CodeModeExecutionError;
      logs: CodeModeLogEntry[];
      warnings: string[];
      reusable: boolean;
    };

export type HostToWorkerMessage =
  | {
      type: "run";
      runId: number;
      code: string;
      preludeScript: string;
      memoryLimitBytes: number;
      maxToolCalls: number;
      maxLogEntries: number;
      maxBoundaryPayloadBytes: number;
    }
  | {
      type: "tool-result";
      runId: number;
      callId: number;
      ok: boolean;
      valueJson?: string;
      error?: string;
    };
