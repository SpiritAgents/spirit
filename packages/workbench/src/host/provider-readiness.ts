import { evaluateProviderModelReadiness } from "@spiritagent/api/provider-readiness";
import type { ModelRef, ProviderListInstancesResponse } from "@spiritagent/api/types";
import { sharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

/** Inspect all instances once per collection pass, even when several sources are offline. */
export async function listBackgroundProviders() {
  const client = await sharedDesktopServerClient(spiritDataDir());
  const { instances } = await client.call<ProviderListInstancesResponse>(
    "provider.listInstances",
    {},
  );
  return instances;
}

export function backgroundModelIssue(options: {
  instances: ProviderListInstancesResponse["instances"];
  modelRef: ModelRef;
  missingModelMessage: string;
  missingCredentialMessage: string;
}): string | undefined {
  const readiness = evaluateProviderModelReadiness(options.instances, options.modelRef);
  if (readiness.ready) {
    const model = options.instances
      .find((item) => item.id === readiness.instanceId)
      ?.models.find((entry) => entry.name === readiness.modelName);
    if (model?.profile && !model.profile.capabilities.includes("languageModel"))
      return options.missingModelMessage;
    return undefined;
  }
  if (readiness.reason === "credentials-missing") return options.missingCredentialMessage;
  return readiness.unavailableDetail
    ? `${options.missingModelMessage} (${readiness.unavailableDetail})`
    : options.missingModelMessage;
}
