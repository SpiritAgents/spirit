import type { ModelRef } from "@spiritagent/config";

import type {
  ProviderInspectedInstanceDto,
  ProviderUnavailableReasonDto,
} from "./provider-types.js";

export type ProviderModelReadinessInput = Pick<
  ProviderInspectedInstanceDto,
  "id" | "enabled" | "status" | "credentialsConfigured" | "unavailableReason" | "unavailableDetail"
> & {
  models: ReadonlyArray<{ name: string }>;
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
        | "instance-disabled"
        | "instance-unavailable"
        | "credentials-missing";
      unavailableReason?: ProviderUnavailableReasonDto;
      unavailableDetail?: string;
    };

/**
 * Single canonical readiness rule shared by Workbench send gate, background preflight
 * (Automation/Dream), Daemon runtime binding, and ACP session auth.
 *
 * A model is ready iff:
 * 1. `modelRef` names a non-empty `providerId` and `name`.
 * 2. The target provider instance exists and declares that model.
 * 3. The instance is enabled and its inspected status is `"ready"`.
 * 4. Registry reports `credentialsConfigured === true` (which is `true` for providers with
 *    zero required credential slots).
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
  if (!instance.models.some((model) => model.name === modelName)) {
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

  return { ready: true, instanceId: instance.id, modelName };
}

export function isProviderModelReady(
  instances: readonly ProviderModelReadinessInput[],
  modelRef: ModelRef | undefined,
): boolean {
  return evaluateProviderModelReadiness(instances, modelRef).ready;
}
