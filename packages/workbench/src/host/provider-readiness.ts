import type { ModelRef, ProviderListInstancesResponse } from "@spiritagent/api/types";
import { modelRefKey } from "@spiritagent/config";
import { sharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import { spiritDataDir, type DesktopConfigFile } from "@spiritagent/sessions/host/storage";

/**
 * Verifies a background task's model is ready to run via Daemon's `provider.listInstances` RPC,
 * so API-key, OAuth, IAM, ADC, and custom-auth providers are all checked uniformly.
 */
export async function assertBackgroundModelReady(options: {
  config: DesktopConfigFile;
  modelRef: ModelRef;
  dataDir?: string;
  missingModelMessage: string;
  missingCredentialMessage: string;
  listInstances?: () => Promise<ProviderListInstancesResponse>;
}): Promise<void> {
  const dataDir = options.dataDir ?? spiritDataDir();
  const response = options.listInstances
    ? await options.listInstances()
    : await (
        await sharedDesktopServerClient(dataDir)
      ).call<ProviderListInstancesResponse>("provider.listInstances", {});
  const instance = response.instances.find((entry) => entry.id === options.modelRef.providerId);
  if (!instance || !instance.models.some((m) => m.name === options.modelRef.name)) {
    throw new Error(options.missingModelMessage);
  }
  if (!instance.enabled || instance.status !== "ready") {
    throw new Error(
      instance.unavailableDetail
        ? `${options.missingCredentialMessage} (${instance.unavailableDetail})`
        : options.missingCredentialMessage,
    );
  }
}

export { modelRefKey };
