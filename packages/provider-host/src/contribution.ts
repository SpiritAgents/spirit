import type {
  HostExtensionManager,
  HostExtensionProviderContribution,
  HostInstalledExtension,
} from "@spiritagent/extensions";

import { ProviderInstanceUnavailableError } from "./errors.js";

export type ProviderContributionUnavailableReason =
  | "extension-missing"
  | "extension-disabled"
  | "contribution-missing";

export interface ResolvedProviderContribution {
  readonly extension: HostInstalledExtension;
  readonly contribution: HostExtensionProviderContribution;
}

export type ProviderContributionResolution =
  | ({ readonly ok: true } & ResolvedProviderContribution)
  | {
      readonly ok: false;
      readonly reason: ProviderContributionUnavailableReason;
      readonly detail: string;
      readonly extension?: HostInstalledExtension;
      readonly contribution?: HostExtensionProviderContribution;
    };

/** Finds one declared provider contribution by ID on an installed extension manifest. */
export function findProviderContribution(
  extension: HostInstalledExtension | undefined,
  providerId: string,
): HostExtensionProviderContribution | undefined {
  return extension?.manifest.contributes?.providers?.find(
    (candidate) => candidate.id === providerId,
  );
}

/**
 * Resolves a provider contribution from an already-loaded extension record, reporting
 * `extension-missing`, `extension-disabled`, or `contribution-missing` with canonical details.
 */
export function resolveProviderContributionFromExtension(
  extension: HostInstalledExtension | undefined,
  extensionId: string,
  providerId: string,
): ProviderContributionResolution {
  if (!extension) {
    return {
      ok: false,
      reason: "extension-missing",
      detail: `Extension "${extensionId}" is not installed.`,
    };
  }
  const contribution = findProviderContribution(extension, providerId);
  if (!extension.enabled) {
    return {
      ok: false,
      reason: "extension-disabled",
      detail: `Extension "${extensionId}" is disabled.`,
      extension,
      ...(contribution !== undefined ? { contribution } : {}),
    };
  }
  if (!contribution) {
    return {
      ok: false,
      reason: "contribution-missing",
      detail: `Extension "${extensionId}" does not contribute provider "${providerId}".`,
      extension,
    };
  }
  return { ok: true, extension, contribution };
}

/** Looks up `(extensionId, providerId)` without throwing when unavailable. */
export async function tryResolveProviderContribution(
  extensionManager: Pick<HostExtensionManager, "get">,
  request: { extensionId: string; providerId: string },
): Promise<ProviderContributionResolution> {
  const extension = await extensionManager.get(request.extensionId);
  return resolveProviderContributionFromExtension(
    extension,
    request.extensionId,
    request.providerId,
  );
}

/**
 * Resolves an enabled extension and its declared provider contribution, throwing
 * `ProviderInstanceUnavailableError` when missing, disabled, or absent from the manifest.
 */
export async function resolveProviderContribution(
  extensionManager: Pick<HostExtensionManager, "get">,
  request: { extensionId: string; providerId: string; instanceId?: string },
): Promise<ResolvedProviderContribution> {
  const resolution = await tryResolveProviderContribution(extensionManager, request);
  if (!resolution.ok) {
    throw new ProviderInstanceUnavailableError(
      request.instanceId ?? request.providerId,
      resolution.reason,
      resolution.detail,
    );
  }
  return {
    extension: resolution.extension,
    contribution: resolution.contribution,
  };
}
