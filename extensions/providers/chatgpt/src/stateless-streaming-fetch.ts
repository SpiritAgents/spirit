import { isJsonObject, type JsonObject, type JsonValue } from "@spiritagent/provider";

/**
 * Top-level Responses API fields rejected by the stateless streaming-only ChatGPT OAuth Responses
 * endpoint. Stripped before sending any request body over the wire.
 */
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
  "service_tier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
];

/**
 * Normalizes an outgoing Responses API JSON body for stateless streaming-only endpoints:
 * - strips unsupported top-level fields (including `max_output_tokens`, `temperature`, `top_p`,
 *   `truncation`, `service_tier`, `previous_response_id`, `metadata`, `user`, etc.)
 * - enforces `store: false` and `stream: true`
 * - rewrites `input[].role === "system"` items to `role: "developer"`
 * - preserves `prompt_cache_key` and all other supported Responses fields
 */
export function patchStatelessStreamingResponsesBody(body: JsonObject): JsonObject {
  const patched: JsonObject = { ...body };
  for (const field of STATELESS_STREAMING_UNSUPPORTED_FIELDS) {
    delete patched[field];
  }
  patched.store = false;
  patched.stream = true;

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

/**
 * Wraps `fetch` to patch outgoing Responses API JSON bodies with
 * `patchStatelessStreamingResponsesBody`. Non-string or non-object bodies pass through untouched.
 */
export function createStatelessStreamingResponsesFetch(
  baseFetch: typeof globalThis.fetch,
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
        body: JSON.stringify(patchStatelessStreamingResponsesBody(parsed)),
      });
    } catch {
      return baseFetch(input, init);
    }
  }) as typeof globalThis.fetch;
}
