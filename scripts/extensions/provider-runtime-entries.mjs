/**
 * Shared ESM runtime modules factored out of the 38 built-in provider bundles into
 * `built-in/extensions/.shared/` so common SDKs are shipped once instead of 38×.
 */
export const SHARED_PROVIDER_RUNTIME_ENTRIES = {
  ai: "ai",
  "spirit-provider": "@spiritagent/provider",
  "spirit-provider-model-knowledge": "@spiritagent/provider/model-knowledge",
  "spirit-provider-preset-chat-completions": "@spiritagent/provider/presets/chat-completions",
  "spirit-provider-preset-messages": "@spiritagent/provider/presets/messages",
  "spirit-provider-preset-openai-images": "@spiritagent/provider/presets/openai-images",
  "spirit-provider-preset-responses": "@spiritagent/provider/presets/responses",
  "ai-sdk-openai-compatible": "@ai-sdk/openai-compatible",
  "ai-sdk-openai": "@ai-sdk/openai",
  "ai-sdk-anthropic": "@ai-sdk/anthropic",
  "ai-sdk-provider": "@ai-sdk/provider",
  "ai-sdk-provider-utils": "@ai-sdk/provider-utils",
  "mcp-server": "@modelcontextprotocol/server",
  zod: "zod",
  "zod-v4": "zod/v4",
  "zod-v3": "zod/v3",
};

/**
 * Packages that have nested overrides under a few vendor SDKs (e.g. google/cerebras).
 * Only rewrite them to `../.shared/*` when resolution points to the hoisted root copy.
 */
export const HOISTED_ONLY_SHARED_SPECIFIERS = new Set([
  "@ai-sdk/provider",
  "@ai-sdk/provider-utils",
]);

/** Reverse map: package specifier -> relative runtime import from `extensions/<provider>/index.mjs`. */
export const SHARED_PROVIDER_RUNTIME_SPECIFIERS = new Map(
  Object.entries(SHARED_PROVIDER_RUNTIME_ENTRIES).map(([chunkName, specifier]) => [
    specifier,
    `../.shared/${chunkName}.mjs`,
  ]),
);
