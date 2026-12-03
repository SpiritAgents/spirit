import type { JsonObject } from "@spiritagent/provider";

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
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (customBaseUrl || defaultFireworksBaseUrl(protocol)).replace(/\/+$/u, "");
  return { protocol, baseUrl };
}
