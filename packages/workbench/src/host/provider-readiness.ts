import { readFile } from "node:fs/promises";
import path from "node:path";

import type { ModelRef, ProviderListInstancesResponse } from "@spiritagent/api/types";
import { modelExistsInProvider, modelRefKey } from "@spiritagent/config";
import { isLegacySpiritConfig } from "@spiritagent/config/provider-config";
import { sharedDesktopServerClient } from "@spiritagent/sessions/host/remote-runtime";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import {
  resolveApiKeyForConfigModel,
  spiritDataDir,
  type DesktopConfigFile,
} from "@spiritagent/sessions/host/storage";

/**
 * Returns true when `<dataDir>/config.json` exists and uses the extension-provider format
 * (non-legacy config with at least one configured provider instance).
 */
export async function isExtensionProviderConfigOnDisk(dataDir = spiritDataDir()): Promise<boolean> {
  const filePath = path.join(dataDir, "config.json");
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return false;
    }
    const providers = (raw as Record<string, unknown>)["providers"];
    return Array.isArray(providers) && providers.length > 0 && !isLegacySpiritConfig(raw);
  } catch {
    return false;
  }
}

/**
 * Verifies a background task's model is ready to run. On extension-provider configs this checks
 * Daemon's provider instance readiness via `provider.listInstances` instead of requiring a
 * plaintext `apiKey` (so OAuth, IAM, ADC, and custom-auth providers work seamlessly).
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
  const isExtensionConfig = await isExtensionProviderConfigOnDisk(dataDir);
  if (isExtensionConfig) {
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
    return;
  }

  if (
    !modelExistsInProvider(
      options.config.providers,
      options.modelRef.providerId,
      options.modelRef.name,
    ) ||
    !resolveModelProfile(options.config, options.modelRef)
  ) {
    throw new Error(options.missingModelMessage);
  }
  const apiKey = await resolveApiKeyForConfigModel(options.config, options.modelRef);
  if (!apiKey) {
    throw new Error(options.missingCredentialMessage);
  }
}

export { modelRefKey };
