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
import type { HostAutomationDefinition } from "@spiritagent/automations";
import type { AutomationTriggerValidator } from "@spiritagent/automations/automation-host-tool";
import type { ModelRef } from "@spiritagent/config";
import type { InstructionDiscoveryContext } from "@spiritagent/instructions/storage";
import type { ApprovalLevel } from "@spiritagent/permissions/approval-level";
import type { EffortToken } from "@spiritagent/provider";
import type { HostFileChangeObserver } from "@spiritagent/workspace/file-rewind";

import type { WebFetchDnsLookup } from "./web-fetch/index.js";

export interface HostAutomationCreateDefaults {
  workspaceRoot: string;
  modelRef: ModelRef;
  effort?: EffortToken;
}

export interface ToolServiceContext {
  readonly context: InstructionDiscoveryContext;
  readonly workspaceRoot: string;
  readonly spiritDataDir: string;
  readonly restrictFilesystemToWorkspace: boolean;
  readonly fileChangeObserver: HostFileChangeObserver | undefined;
  readonly getModelCompatibilityProfile:
    | (() => HostToolModelCompatibilityProfile | undefined)
    | undefined;
  readonly getApprovalLevel: (() => ApprovalLevel) | undefined;
  readonly getAutomationCreateDefaults: (() => HostAutomationCreateDefaults) | undefined;
  readonly validateAutomationTrigger: AutomationTriggerValidator | undefined;
  readonly onAutomationCreated: ((definition: HostAutomationDefinition) => void) | undefined;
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
