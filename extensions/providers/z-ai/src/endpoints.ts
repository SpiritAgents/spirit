import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const Z_AI_BASE_URL = "https://api.z.ai/api/paas/v4";

export function resolveZAiBaseUrl(config: JsonObject): string {
  return readBaseUrl(config, Z_AI_BASE_URL);
}
