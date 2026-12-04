import type { ProviderManifestCapability } from "@spiritagent/provider";

export type ProviderInstanceUnavailableReason =
  | "extension-missing"
  | "extension-disabled"
  | "contribution-missing"
  | "activation-failed"
  | "capability-mismatch"
  | "instance-disabled";

/** Thrown when a configured provider instance cannot be activated or used. */
export class ProviderInstanceUnavailableError extends Error {
  readonly instanceId: string;
  readonly reason: ProviderInstanceUnavailableReason;
  readonly detail?: string;

  constructor(
    instanceId: string,
    reason: ProviderInstanceUnavailableReason,
    detail?: string,
    options?: ErrorOptions,
  ) {
    const suffix = detail ? `: ${detail}` : "";
    super(`Provider instance "${instanceId}" is unavailable (${reason})${suffix}`, options);
    this.name = "ProviderInstanceUnavailableError";
    this.instanceId = instanceId;
    this.reason = reason;
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}

/** Thrown when a requested model is not configured on the target provider instance. */
export class ProviderModelNotFoundError extends Error {
  readonly instanceId: string;
  readonly modelName: string;

  constructor(instanceId: string, modelName: string) {
    super(`Model "${modelName}" is not configured on provider instance "${instanceId}".`);
    this.name = "ProviderModelNotFoundError";
    this.instanceId = instanceId;
    this.modelName = modelName;
  }
}

/** Thrown when an instance is invoked for a capability facet it does not implement. */
export class ProviderCapabilityUnsupportedError extends Error {
  readonly instanceId: string;
  readonly capability: ProviderManifestCapability;

  constructor(instanceId: string, capability: ProviderManifestCapability) {
    super(`Provider instance "${instanceId}" does not support capability "${capability}".`);
    this.name = "ProviderCapabilityUnsupportedError";
    this.instanceId = instanceId;
    this.capability = capability;
  }
}

/** Thrown when an OAuth loopback callback step is requested over remote (non-same-host) access. */
export class ProviderLoopbackUnavailableError extends Error {
  constructor(
    message = "Loopback OAuth authorization is unavailable over remote (non-same-host) access. Use device-code authorization or connect from the same host.",
  ) {
    super(message);
    this.name = "ProviderLoopbackUnavailableError";
  }
}
