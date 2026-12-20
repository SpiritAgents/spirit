import type { JsonValue, LspDiagnostic, ToolExecutionOutput } from "@spiritagent/agent-core";
import { APPEND_DIAGNOSTICS_AFTER_WRITES, HOST_WRITE_TOOL_NAMES } from "@spiritagent/agent-core";
import { buildLspWriteDiagnosticsUi, formatDiagnosticsSummaryBlock } from "@spiritagent/agent-core";

import { DEFAULT_LSP_TIMING } from "./config.js";
import { LspTimeoutError } from "./errors.js";
import { resolveWorkspaceFilePath } from "./paths.js";

export interface LspDiagnosticsWriteTarget {
  readonly enabled: boolean;
  readonly workspaceRoot: string;
  hasReadyProviderForPath(resolvedPath: string): boolean;
  getDiagnosticsForPath(
    inputPath: string,
    waitMs?: number,
  ): Promise<{ relativePath: string; diagnostics: LspDiagnostic[]; formatted: string }>;
}

function tryMergeJsonField(text: string, extraFields: Record<string, unknown>): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    return JSON.stringify({
      ...(parsed as Record<string, unknown>),
      ...extraFields,
    });
  } catch {
    return undefined;
  }
}

export async function appendLspDiagnosticsAfterWriteIfNeeded(
  lsp: LspDiagnosticsWriteTarget | undefined,
  request: JsonValue,
  output: ToolExecutionOutput,
): Promise<ToolExecutionOutput> {
  if (!APPEND_DIAGNOSTICS_AFTER_WRITES || !lsp?.enabled) {
    return output;
  }

  const resolvedPath = resolvedPathFromWriteRequest(lsp.workspaceRoot, request);
  if (!resolvedPath || !lsp.hasReadyProviderForPath(resolvedPath)) {
    return output;
  }

  try {
    const diagnostics = await lsp.getDiagnosticsForPath(
      resolvedPath,
      DEFAULT_LSP_TIMING.writeAppendDiagnosticsWaitMs,
    );
    const block = formatDiagnosticsSummaryBlock(diagnostics.relativePath, diagnostics.diagnostics);
    const lspWriteDiagnostics = buildLspWriteDiagnosticsUi(
      diagnostics.relativePath,
      diagnostics.diagnostics,
    );
    if (!block) {
      return lspWriteDiagnostics
        ? { ...output, hostUi: { ...output.hostUi, lspWriteDiagnostics } }
        : output;
    }
    const extraFields = {
      diagnostics: {
        path: diagnostics.relativePath,
        items: diagnostics.diagnostics,
        summary: block.trim(),
      },
    };
    const rawSummary = output.summaryText ?? "";
    const mergedJson = tryMergeJsonField(rawSummary, extraFields);
    const summaryText = mergedJson ?? `${rawSummary}${block}`.trim();
    return {
      ...output,
      summaryText,
      content: output.content.map((part) => {
        if (part.type !== "text") {
          return part;
        }
        const mergedPart =
          part.text === rawSummary ? mergedJson : tryMergeJsonField(part.text, extraFields);
        return { type: "text", text: mergedPart ?? `${part.text}${block}` };
      }),
      ...(lspWriteDiagnostics ? { hostUi: { ...output.hostUi, lspWriteDiagnostics } } : {}),
    };
  } catch (error) {
    if (!(error instanceof LspTimeoutError)) {
      return output;
    }
    const note = "\n\n[lsp]\n(diagnostics pending or timed out)";
    const extraFields = { diagnosticsPending: true };
    const rawSummary = output.summaryText ?? "";
    const mergedJson = tryMergeJsonField(rawSummary, extraFields);
    return {
      ...output,
      summaryText: mergedJson ?? `${rawSummary}${note}`.trim(),
      content: output.content.map((part) => {
        if (part.type !== "text") {
          return part;
        }
        const mergedPart =
          part.text === rawSummary ? mergedJson : tryMergeJsonField(part.text, extraFields);
        return { type: "text", text: mergedPart ?? `${part.text}${note}` };
      }),
    };
  }
}

function resolvedPathFromWriteRequest(
  workspaceRoot: string,
  request: JsonValue,
): string | undefined {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return undefined;
  }
  const record = request as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name : "";
  if (!HOST_WRITE_TOOL_NAMES.has(name)) {
    return undefined;
  }
  if (name === "apply_patch") {
    const operation = record.operation;
    if (typeof operation !== "object" || operation === null || Array.isArray(operation)) {
      return undefined;
    }
    const pathValue = (operation as Record<string, unknown>).path;
    if (typeof pathValue !== "string") {
      return undefined;
    }
    try {
      return resolveWorkspaceFilePath(workspaceRoot, pathValue);
    } catch {
      return undefined;
    }
  }
  const pathValue = record.path;
  if (typeof pathValue !== "string") {
    return undefined;
  }
  try {
    return resolveWorkspaceFilePath(workspaceRoot, pathValue);
  } catch {
    return undefined;
  }
}
