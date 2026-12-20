import type { JsonObject, JsonValue, ProviderTurnRequest } from "@spiritagent/provider";
import { isJsonObject } from "@spiritagent/provider";

const DEFAULT_ANTHROPIC_THINKING_BUDGET = 10_000;

export function isOpenRouterAnthropicRoute(modelName: string): boolean {
  return modelName.trim().toLowerCase().startsWith("anthropic/claude-");
}

/**
 * Computes OpenRouter's unified `{ reasoning: { enabled, effort | max_tokens } }` body for
 * `anthropic/claude-*` routes over OpenAI Chat / Responses, replacing `reasoning_effort` and
 * Anthropic-Messages `thinking`.
 */
export function buildOpenRouterAnthropicReasoningBody(
  request: Pick<ProviderTurnRequest, "model" | "knobs">,
): JsonObject | "omit" | undefined {
  if (!isOpenRouterAnthropicRoute(request.model.name)) {
    return undefined;
  }

  const effort = request.knobs.effort;
  const thinking = request.knobs.thinking;

  if (effort === "none") {
    return { effort: "none" };
  }

  if (thinking === false) {
    return effort !== undefined ? { enabled: false, effort } : { enabled: false };
  }

  if (thinking === true) {
    if (effort !== undefined) {
      return { enabled: true, effort };
    }
    return { enabled: true, max_tokens: DEFAULT_ANTHROPIC_THINKING_BUDGET };
  }

  if (effort !== undefined) {
    return { enabled: true, effort };
  }

  return undefined;
}

export function createOpenRouterAnthropicReasoningFetch(
  reasoning: JsonObject | "omit",
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }

    const body = init.body;
    if (
      reasoning === "omit" &&
      !body.includes('"reasoning"') &&
      !body.includes('"reasoning_effort"') &&
      !body.includes('"thinking"') &&
      !body.includes("\\u")
    ) {
      return baseFetch(input, init);
    }

    let parsed: JsonValue;
    try {
      parsed = JSON.parse(body) as JsonValue;
    } catch {
      return baseFetch(input, init);
    }
    if (!isJsonObject(parsed)) {
      return baseFetch(input, init);
    }

    let changed = false;
    if (Object.hasOwn(parsed, "reasoning")) {
      delete parsed.reasoning;
      changed = true;
    }
    if (Object.hasOwn(parsed, "reasoning_effort")) {
      delete parsed.reasoning_effort;
      changed = true;
    }
    if (Object.hasOwn(parsed, "thinking")) {
      delete parsed.thinking;
      changed = true;
    }
    if (reasoning !== "omit") {
      parsed.reasoning = reasoning;
      changed = true;
    }
    if (!changed) {
      return baseFetch(input, init);
    }
    return baseFetch(input, { ...init, body: JSON.stringify(parsed) });
  };
}
