import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const DEFAULT_FIREWORKS_BASE_URL = "https://api.fireworks.ai/inference/v1";
export const DEFAULT_FIREWORKS_ANTHROPIC_BASE_URL = "https://api.fireworks.ai/inference";

export type FireworksProtocol = "chat-completions" | "responses" | "messages";

export function normalizeFireworksProtocol(value: unknown): FireworksProtocol {
  switch (value) {
    case "responses":
      return "responses";
    case "messages":
      return "messages";
    default:
      return "chat-completions";
  }
}

export function defaultFireworksBaseUrl(protocol: FireworksProtocol): string {
  return protocol === "messages"
    ? DEFAULT_FIREWORKS_ANTHROPIC_BASE_URL
    : DEFAULT_FIREWORKS_BASE_URL;
}

export function resolveFireworksBaseUrl(config: JsonObject): {
  protocol: FireworksProtocol;
  baseUrl: string;
} {
  const protocol = normalizeFireworksProtocol(config.protocol);
  return { protocol, baseUrl: readBaseUrl(config, defaultFireworksBaseUrl(protocol)) };
}
