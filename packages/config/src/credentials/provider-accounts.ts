import { PROVIDER_KEYRING_SERVICE, providerUnifiedSlotAccount } from "../provider-credentials.js";

export const KEYRING_SERVICE = PROVIDER_KEYRING_SERVICE;

/** Uniform internal keyring account for a provider credential slot: `provider::{instanceId}::{slot}`. */
export function providerInternalSlotAccount(instanceId: string, slot: string): string {
  return providerUnifiedSlotAccount(instanceId, slot);
}
