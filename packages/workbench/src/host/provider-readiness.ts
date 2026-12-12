import { evaluateProviderModelReadiness } from "@spiritagent/api/provider-readiness";
import type { ModelRef, ProviderListInstancesResponse } from "@spiritagent/api/types";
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
  const readiness = evaluateProviderModelReadiness(response.instances, options.modelRef);
  if (readiness.ready) {
    return;
  }
  if (
    readiness.reason === "empty-model-ref" ||
    readiness.reason === "instance-missing" ||
    readiness.reason === "model-missing"
  ) {
    throw new Error(options.missingModelMessage);
  }
  throw new Error(
    readiness.unavailableDetail
      ? `${options.missingCredentialMessage} (${readiness.unavailableDetail})`
      : options.missingCredentialMessage,
  );
}
