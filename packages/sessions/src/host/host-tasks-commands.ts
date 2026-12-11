import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import {
  evaluateWorkspaceTasksTrustGate,
  loadTaskFiles,
  resolveWorkspaceTasks,
  type LoadedTaskFile,
  type ResolveWorkspaceTasksResult,
  type ResolvedTask,
  type TaskPlatform,
  type TaskVariableContext,
  type WorkspaceTasksTrustGateResult,
} from "@spiritagent/tasks";
import {
  defaultShellForPty,
  shellRunCommandArgs,
} from "@spiritagent/process/default-terminal-shell";
import {
  buildShellCommandLine,
  buildTaskInvocation,
  type TaskShellDefinition,
} from "@spiritagent/tasks/runtime";

import type { DesktopResolveTaskForRunResult, DesktopTaskMenuItem } from "@spiritagent/api/types";
import { spiritDataDir } from "./storage.js";

export interface TasksCommandContext {
  workspaceRoot?: string;
  spiritDataDir?: string;
}

export interface WorkspaceTaskListItem {
  key: string;
  label: string;
  detail?: string;
  type: ResolvedTask["type"];
  commandPreview: string;
  sourceFile: string;
  isBackground: boolean;
}

export interface WorkspaceTasksListResult {
  trustStatus: WorkspaceTasksTrustGateResult["status"];
  items: WorkspaceTaskListItem[];
}

export interface WorkspaceTaskRunResult {
  key: string;
  label: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface TaskFilesWithTrust {
  files: LoadedTaskFile[];
  gate: WorkspaceTasksTrustGateResult;
}

export interface TaskRunResolver {
  resolveTaskForRun(
    input: TasksCommandContext & { key: string },
  ): Promise<DesktopResolveTaskForRunResult>;
  resolveTaskByLabel(
    input: TasksCommandContext & { label: string },
  ): Promise<DesktopResolveTaskForRunResult>;
  /** Drops cached resolutions (file content changed or a trust decision was applied). */
  invalidate(): void;
}

export async function listTaskMenuItemsCommand(
  context: TasksCommandContext,
): Promise<DesktopTaskMenuItem[]> {
  const result = await loadAndResolveTasks(context);
  return result.menuItems;
}

// The trust verdict is evaluated on every load (never cached): workspace-controlled
// sources drop out entirely until the workspace content hash is allowed.
export async function evaluateAndFilterTaskFiles(
  context: TasksCommandContext,
): Promise<TaskFilesWithTrust> {
  const dataDir = context.spiritDataDir ?? spiritDataDir();
  const files = await loadTaskFiles({
    ...(context.workspaceRoot !== undefined ? { workspaceRoot: context.workspaceRoot } : {}),
    spiritDataDir: dataDir,
  });
  const gate = await evaluateWorkspaceTasksTrustGate({
    spiritDataDir: dataDir,
    workspaceRoot: context.workspaceRoot,
    files,
  });
  if (gate.status === "allow") {
    return { files, gate };
  }
  return { files: files.filter((file) => file.sourceKind === "user"), gate };
}

export async function listWorkspaceTasksSnapshot(
  context: TasksCommandContext,
): Promise<WorkspaceTasksListResult> {
  const { files, gate } = await evaluateAndFilterTaskFiles(context);
  const resolved = resolveTaskFiles(context, files);
  return {
    trustStatus: gate.status,
    items: resolved.tasks
      .filter((task) => !task.hide)
      .map((task) => ({
        key: task.key,
        label: task.label,
        ...(task.detail !== undefined ? { detail: task.detail } : {}),
        type: task.type,
        commandPreview: buildShellCommandLine(task.command, task.args),
        sourceFile: task.sourceFile,
        isBackground: task.isBackground,
      })),
  };
}

const MAX_TASK_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TASK_RUN_TIMEOUT_MS = 120_000;
const KILL_ESCALATION_GRACE_MS = 500;

export interface BoundedUtf8Accumulator {
  push(chunk: Buffer): void;
  end(): string;
}

export function createBoundedUtf8Accumulator(
  maxBytes = MAX_TASK_OUTPUT_BYTES,
): BoundedUtf8Accumulator {
  const decoder = new StringDecoder("utf8");
  let text = "";
  let bytesUsed = 0;
  let truncated = false;

  const appendDecoded = (decoded: string): void => {
    if (!decoded || truncated) {
      return;
    }
    const chunkBytes = Buffer.from(decoded, "utf8");
    const remaining = Math.max(0, maxBytes - bytesUsed);
    if (chunkBytes.length <= remaining) {
      text += decoded;
      bytesUsed += chunkBytes.length;
      return;
    }
    const kept = new StringDecoder("utf8").write(chunkBytes.subarray(0, remaining));
    text += `${kept}\n…(output truncated)`;
    bytesUsed += Buffer.byteLength(kept, "utf8");
    truncated = true;
  };

  return {
    push(chunk: Buffer): void {
      if (truncated) {
        return;
      }
      appendDecoded(decoder.write(chunk));
    },
    end(): string {
      if (!truncated) {
        appendDecoded(decoder.end());
      }
      return text;
    },
  };
}

export function selectTaskForRun(
  tasks: readonly ResolvedTask[],
  rawSelector: string,
  gate: WorkspaceTasksTrustGateResult,
): ResolvedTask {
  const selector = rawSelector.trim();
  if (!selector) {
    throw new Error("Task selector must not be empty.");
  }
  const byKey = tasks.find((item) => item.key === selector);
  if (byKey) {
    return byKey;
  }
  const exactLabelMatches = tasks.filter((item) => item.label === selector);
  if (exactLabelMatches.length === 1) {
    return exactLabelMatches[0]!;
  }
  if (exactLabelMatches.length > 1) {
    throw new Error(`Multiple tasks match "${selector}". Specify the task key instead.`);
  }
  const lower = selector.toLowerCase();
  const caseInsensitiveMatches = tasks.filter((item) => item.label.toLowerCase() === lower);
  if (caseInsensitiveMatches.length === 1) {
    return caseInsensitiveMatches[0]!;
  }
  if (caseInsensitiveMatches.length > 1) {
    throw new Error(`Multiple tasks match "${selector}". Specify the task key instead.`);
  }
  if (gate.status === "needsPrompt" || gate.status === "denied") {
    throw new Error(
      `Task "${selector}" not found (workspace tasks are currently untrusted: ${gate.status}).`,
    );
  }
  throw new Error(`Task not found: ${selector}`);
}

export async function runWorkspaceTaskOnce(
  context: TasksCommandContext & { task: string; timeoutMs?: number },
): Promise<WorkspaceTaskRunResult> {
  const selector = context.task.trim();
  if (!selector) {
    throw new Error("Task selector must not be empty.");
  }
  const { files, gate } = await evaluateAndFilterTaskFiles(context);
  const resolved = resolveTaskFiles(context, files);
  const target = selectTaskForRun(resolved.tasks, selector, gate);

  const invocation = buildTaskInvocation(target, defaultTaskShell());
  const cwd = target.options.cwd ?? context.workspaceRoot ?? process.cwd();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...target.options.env,
  };
  const timeoutMs = context.timeoutMs ?? DEFAULT_TASK_RUN_TIMEOUT_MS;
  const startedAt = Date.now();
  const isPosix = process.platform !== "win32";

  return new Promise<WorkspaceTaskRunResult>((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...(isPosix ? { detached: true } : {}),
    });
    const stdoutAccumulator = createBoundedUtf8Accumulator(MAX_TASK_OUTPUT_BYTES);
    const stderrAccumulator = createBoundedUtf8Accumulator(MAX_TASK_OUTPUT_BYTES);
    let timedOut = false;
    let settled = false;
    let escalationTimer: NodeJS.Timeout | undefined;

    const clearTimers = (): void => {
      clearTimeout(timer);
      if (escalationTimer !== undefined) {
        clearTimeout(escalationTimer);
        escalationTimer = undefined;
      }
    };

    const terminateProcessTree = (): void => {
      const pid = child.pid;
      if (isPosix && pid !== undefined) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try {
            child.kill("SIGTERM");
          } catch {
            // Process already exited.
          }
        }
        escalationTimer = setTimeout(() => {
          if (settled) {
            return;
          }
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try {
              child.kill("SIGKILL");
            } catch {
              // Process already exited.
            }
          }
        }, KILL_ESCALATION_GRACE_MS);
        escalationTimer.unref();
        return;
      }
      if (!isPosix && pid !== undefined) {
        try {
          const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.once("error", () => {
            try {
              child.kill();
            } catch {
              // Process already exited.
            }
          });
          killer.unref();
        } catch {
          try {
            child.kill();
          } catch {
            // Process already exited.
          }
        }
        return;
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // Process already exited.
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutAccumulator.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrAccumulator.push(chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree();
    }, timeoutMs);
    timer.unref();

    child.once("error", (err) => {
      settled = true;
      clearTimers();
      reject(err);
    });
    child.once("close", (exitCode) => {
      settled = true;
      clearTimers();
      resolve({
        key: target.key,
        label: target.label,
        exitCode,
        stdout: stdoutAccumulator.end(),
        stderr: stderrAccumulator.end(),
        timedOut,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    });
  });
}

export function resolveTaskMenuItems(
  context: TasksCommandContext,
  files: LoadedTaskFile[],
): DesktopTaskMenuItem[] {
  return resolveTaskFiles(context, files).menuItems;
}

// Tasks with runOptions.reevaluateOnRerun === false resolve once and reuse that first
// resolution for every later rerun; all other tasks resolve fresh per call.
export function createTaskRunResolver(): TaskRunResolver {
  const cachedByKey = new Map<string, { task: ResolvedTask; defaultShell: TaskShellDefinition }>();

  const finish = (task: ResolvedTask): DesktopResolveTaskForRunResult => {
    const cached = cachedByKey.get(task.key);
    if (cached !== undefined) {
      return { status: "ok", task: cached.task, defaultShell: cached.defaultShell };
    }
    const defaultShell = defaultTaskShell();
    if (task.runOptions.reevaluateOnRerun === false) {
      cachedByKey.set(task.key, { task, defaultShell });
    }
    return { status: "ok", task, defaultShell };
  };

  return {
    async resolveTaskForRun(input) {
      const cached = cachedByKey.get(input.key);
      if (cached !== undefined) {
        return { status: "ok", task: cached.task, defaultShell: cached.defaultShell };
      }
      const result = await loadAndResolveTasks(input);
      const task = result.tasks.find((candidate) => candidate.key === input.key);
      if (task === undefined) {
        return { status: "notFound" };
      }
      return finish(task);
    },
    async resolveTaskByLabel(input) {
      const result = await loadAndResolveTasks(input);
      const task = result.tasks.find((candidate) => candidate.label === input.label);
      if (task === undefined) {
        return { status: "notFound" };
      }
      return finish(task);
    },
    invalidate() {
      cachedByKey.clear();
    },
  };
}

async function loadAndResolveTasks(
  context: TasksCommandContext,
): Promise<ResolveWorkspaceTasksResult> {
  const { files } = await evaluateAndFilterTaskFiles(context);
  return resolveTaskFiles(context, files);
}

export function resolveTaskFiles(
  context: TasksCommandContext,
  files: LoadedTaskFile[],
): ResolveWorkspaceTasksResult {
  const variableContext: TaskVariableContext = {
    ...(context.workspaceRoot !== undefined ? { workspaceFolder: context.workspaceRoot } : {}),
    cwd: process.cwd(),
    userHome: os.homedir(),
    env: process.env,
    pathSeparator: path.sep,
  };
  const result = resolveWorkspaceTasks({
    files,
    variableContext,
    platform: currentTaskPlatform(),
  });
  if (tasksDebugEnabled()) {
    for (const hidden of result.hiddenReasons) {
      console.warn(`[desktop-host][tasks] hidden ${hidden.key} rule=${hidden.rule}`);
    }
  }
  return result;
}

function defaultTaskShell(): TaskShellDefinition {
  const { file } = defaultShellForPty();
  return { executable: file, args: shellRunCommandArgs(file) };
}

function currentTaskPlatform(): TaskPlatform {
  if (process.platform === "win32") {
    return "win32";
  }
  if (process.platform === "darwin") {
    return "darwin";
  }
  return "linux";
}

/** Env var `SPIRIT_DESKTOP_TASKS_DEBUG`: logs per-task hidden reasons (rule ids) on every resolve. */
export function tasksDebugEnabled(): boolean {
  const raw = process.env.SPIRIT_DESKTOP_TASKS_DEBUG?.trim().toLowerCase() ?? "";
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}
