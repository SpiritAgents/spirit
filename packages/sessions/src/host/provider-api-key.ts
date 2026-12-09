import { modelRefKey, type ModelRef } from "@spiritagent/config";

export interface ModelKeyPresenceProfile {
  providerId: string;
  name: string;
}

/**
 * Per-model keyring presence: the provider entry's internal keyring credential
 * (`provider::{id}` or a `credentials` slot account). Excludes env vars and declared
 * external channels (snapshot `keyConfigured` semantics).
 */
export function buildModelSecretKeyPresence(
  profiles: ModelKeyPresenceProfile[],
  hasProviderKey: (providerId: string) => boolean,
): Record<string, boolean> {
  const providerCache = new Map<string, boolean>();
  const out: Record<string, boolean> = {};
  for (const profile of profiles) {
    const ref: ModelRef = { providerId: profile.providerId, name: profile.name };
    let present = providerCache.get(profile.providerId);
    if (present === undefined) {
      present = hasProviderKey(profile.providerId);
      providerCache.set(profile.providerId, present);
    }
    out[modelRefKey(ref)] = present;
  }
  return out;
}
