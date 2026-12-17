import { isJsonObject, type JsonObject, type JsonValue } from "@spiritagent/provider";
import { readNonEmptyString } from "@spiritagent/provider/helpers";

const STATELESS_STREAMING_UNSUPPORTED_FIELDS: readonly string[] = [
  "background",
  "conversation",
  "max_completion_tokens",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "previous_response_id",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
];

export interface StatelessStreamingResponsesOptions {
  /** Sending the tier after SDK validation allows dynamic catalog IDs. */
  serviceTier?: string;
}

/** The OAuth endpoint requires stateless streaming with developer-role instructions. */
export function patchStatelessStreamingResponsesBody(
  body: JsonObject,
  options?: StatelessStreamingResponsesOptions,
): JsonObject {
  const patched: JsonObject = { ...body };
  for (const field of STATELESS_STREAMING_UNSUPPORTED_FIELDS) {
    delete patched[field];
  }
  patched.store = false;
  patched.stream = true;

  const serviceTier = readNonEmptyString(options?.serviceTier);
  if (serviceTier) {
    patched.service_tier = serviceTier;
  }

  if (Array.isArray(patched.input)) {
    patched.input = patched.input.map((item) => {
      if (isJsonObject(item) && item.role === "system") {
        return { ...item, role: "developer" };
      }
      return item;
    });
  }

  return patched;
}

export function createStatelessStreamingResponsesFetch(
  baseFetch: typeof globalThis.fetch,
  options?: StatelessStreamingResponsesOptions,
): typeof globalThis.fetch {
  return (async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    if (!init?.body || typeof init.body !== "string") {
      return baseFetch(input, init);
    }

    try {
      const parsed = JSON.parse(init.body) as JsonValue;
      if (!isJsonObject(parsed)) {
        return baseFetch(input, init);
      }
      return baseFetch(input, {
        ...init,
        body: JSON.stringify(patchStatelessStreamingResponsesBody(parsed, options)),
      });
    } catch {
      return baseFetch(input, init);
    }
  }) as typeof globalThis.fetch;
}
