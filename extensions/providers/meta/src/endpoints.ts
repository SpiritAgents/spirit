import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const DEFAULT_META_BASE_URL = "https://api.meta.ai/v1";

export function resolveMetaBaseUrl(config: JsonObject): string {
  return readBaseUrl(config, DEFAULT_META_BASE_URL);
}
