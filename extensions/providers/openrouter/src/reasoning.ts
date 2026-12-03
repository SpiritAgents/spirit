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
  request: Pick<ProviderTurnRequest, "model" | "knobs" | "purpose">,
): JsonObject | "omit" | undefined {
  if (!isOpenRouterAnthropicRoute(request.model.name)) {
    return undefined;
  }

  if (request.purpose === "code-completion") {
    return { enabled: false };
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

/**
 * Fetch middleware that replaces `reasoning` / `reasoning_effort` / `thinking` in outgoing JSON
 * bodies with OpenRouter's unified `reasoning` object for `anthropic/claude-*` routes.
 */
export function createOpenRouterAnthropicReasoningFetch(
  reasoning: JsonObject | "omit",
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      return baseFetch(input, init);
    }
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(init.body) as JsonValue;
    } catch {
      return baseFetch(input, init);
    }
    if (!isJsonObject(parsed)) {
      return baseFetch(input, init);
    }

    const patched: JsonObject = { ...parsed };
    delete patched.reasoning;
    delete patched.reasoning_effort;
    delete patched.thinking;
    if (reasoning !== "omit") {
      patched.reasoning = reasoning;
    }
    return baseFetch(input, { ...init, body: JSON.stringify(patched) });
  };
}
