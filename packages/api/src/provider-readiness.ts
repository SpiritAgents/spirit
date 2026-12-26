import type { ModelRef } from "@spiritagent/config";
import {
  CORE_MODEL_CAPABILITIES,
  supportsConversationModel,
  type CoreModelCapability,
  type ResolvedModelCapability,
} from "@spiritagent/provider";

import type {
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
  ProviderInspectedModelDto,
  ProviderUnavailableReasonDto,
} from "./provider-types.js";

export { resolveDirectModelCapability, supportsConversationModel } from "@spiritagent/provider";
export type { CoreModelCapability, ResolvedModelCapability };

/** Present the same provider-specific manual model choices in every setup client. */
export function manualModelCapabilityChoices(
  contribution: Pick<ProviderContributionSummaryDto, "capabilities" | "modelCapabilities">,
): Array<{ id: CoreModelCapability } | ResolvedModelCapability> {
  return [
    ...CORE_MODEL_CAPABILITIES.filter(
      (id) =>
        id !== "languageModel" ||
        contribution.capabilities.includes("chat") ||
        contribution.capabilities.includes("harness"),
    ).map((id) => ({ id })),
    ...(contribution.modelCapabilities ?? []),
  ];
}

export type ProviderModelReadinessInput = Pick<
  ProviderInspectedInstanceDto,
  | "id"
  | "enabled"
  | "status"
  | "credentialsConfigured"
  | "unavailableReason"
  | "unavailableDetail"
  | "modelCapabilities"
> & {
  contribution?: Pick<ProviderContributionSummaryDto, "capabilities">;
  models: ReadonlyArray<Pick<ProviderInspectedModelDto, "name" | "isManual" | "profile">>;
};

export type ProviderModelReadinessResult =
  | {
      ready: true;
      instanceId: string;
      modelName: string;
    }
  | {
      ready: false;
      reason:
        | "empty-model-ref"
        | "instance-missing"
        | "model-missing"
        | "model-unsupported"
        | "instance-disabled"
        | "instance-unavailable"
        | "credentials-missing";
      unavailableReason?: ProviderUnavailableReasonDto;
      unavailableDetail?: string;
    };

/** The send gate, background jobs, daemon and ACP share this policy.
 * The registry counts providers without required credential slots as configured.
 */
export function evaluateProviderModelReadiness(
  instances: readonly ProviderModelReadinessInput[],
  modelRef: ModelRef | undefined,
): ProviderModelReadinessResult {
  const providerId = modelRef?.providerId?.trim() ?? "";
  const modelName = modelRef?.name?.trim() ?? "";
  if (!providerId || !modelName) {
    return { ready: false, reason: "empty-model-ref" };
  }

  const instance = instances.find((entry) => entry.id === providerId);
  if (!instance) {
    return { ready: false, reason: "instance-missing" };
  }
  const model = instance.models.find((entry) => entry.name === modelName);
  if (!model) {
    return { ready: false, reason: "model-missing" };
  }
  if (!instance.enabled) {
    return {
      ready: false,
      reason: "instance-disabled",
      unavailableReason: instance.unavailableReason ?? "instance-disabled",
      ...(instance.unavailableDetail !== undefined
        ? { unavailableDetail: instance.unavailableDetail }
        : {}),
    };
  }
  if (instance.status !== "ready") {
    return {
      ready: false,
      reason: "instance-unavailable",
      ...(instance.unavailableReason !== undefined
        ? { unavailableReason: instance.unavailableReason }
        : {}),
      ...(instance.unavailableDetail !== undefined
        ? { unavailableDetail: instance.unavailableDetail }
        : {}),
    };
  }
  if (instance.credentialsConfigured !== true) {
    return { ready: false, reason: "credentials-missing" };
  }
  if (
    !supportsConversationModel(model, {
      capabilities: instance.contribution?.capabilities ?? [],
      modelCapabilities: instance.modelCapabilities,
    })
  ) {
    return { ready: false, reason: "model-unsupported" };
  }

  return { ready: true, instanceId: instance.id, modelName };
}

export function isProviderModelReady(
  instances: readonly ProviderModelReadinessInput[],
  modelRef: ModelRef | undefined,
): boolean {
  return evaluateProviderModelReadiness(instances, modelRef).ready;
}
