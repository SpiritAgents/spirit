import { realpathSync } from "node:fs";
import path from "node:path";

import type {
  HostBuiltinToolDefinitionEnvironment,
  HostToolContentPart,
  HostToolExecutionOutput,
  HostToolModelCompatibilityProfile,
  HostToolRequestMetadata,
  HostToolTextContentPart,
} from "@spiritagent/api/tools";
import type { InstructionDiscoveryContext } from "@spiritagent/instructions/storage";
import type { ApprovalLevel } from "@spiritagent/permissions/approval-level";
import type { HostFileChangeObserver } from "@spiritagent/workspace/file-rewind";

import type { WebFetchDnsLookup } from "./web-fetch/index.js";

export interface ToolServiceContext {
  /** Freeze media before a later tool call can replace or remove its source. */
  readonly persistMedia?: ((bytes: Uint8Array, extension: string) => Promise<string>) | undefined;
  readonly context: InstructionDiscoveryContext;
  readonly workspaceRoot: string;
  readonly spiritDataDir: string;
  readonly threadId: string | undefined;
  readonly restrictFilesystemToWorkspace: boolean;
  readonly fileChangeObserver: HostFileChangeObserver | undefined;
  readonly getModelCompatibilityProfile:
    | (() => HostToolModelCompatibilityProfile | undefined)
    | undefined;
  readonly getApprovalLevel: (() => ApprovalLevel) | undefined;
  readonly webFetchLookup: WebFetchDnsLookup | undefined;
  readonly webFetchImpl: typeof fetch | undefined;
  toolDefinitionEnvironment(): HostBuiltinToolDefinitionEnvironment;
  requestMetadataFor(request: object): HostToolRequestMetadata | undefined;
}

export function canonicalWorkspaceRoot(workspaceRoot: string): string {
  try {
    return realpathSync(workspaceRoot);
  } catch {
    return path.resolve(workspaceRoot);
  }
}

export function createHostToolOutput(
  summaryText: string,
  extraContent: HostToolContentPart[] = [],
): HostToolExecutionOutput {
  return {
    content: [
      ...(summaryText.length > 0
        ? [{ type: "text", text: summaryText } satisfies HostToolTextContentPart]
        : []),
      ...extraContent,
    ],
    summaryText,
  };
}

export function createHostToolTextOutput(text: string): HostToolExecutionOutput {
  return createHostToolOutput(text);
}
