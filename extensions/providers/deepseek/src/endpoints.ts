import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const DEEPSEEK_OPENAI_CHAT_BASE_URL = "https://api.deepseek.com/v1";

export function resolveDeepSeekBaseUrl(config: JsonObject): string {
  return readBaseUrl(config, DEEPSEEK_OPENAI_CHAT_BASE_URL);
}
