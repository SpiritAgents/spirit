import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const hoistedNodeModules = path.join(repoRoot, "node_modules");
const isWin32 = process.platform === "win32";

/**
 * Shared ESM runtime modules factored out of built-in provider and feature/connector
 * extension bundles into `built-in/extensions/.shared/` so common SDKs are shipped once.
 */
export const SHARED_PROVIDER_RUNTIME_ENTRIES = {
  ai: "ai",
  "spirit-provider": "@spiritagent/provider",
  "spirit-provider-helpers": "@spiritagent/provider/helpers",
  "spirit-provider-mcp": "@spiritagent/provider/mcp",
  "spirit-provider-model-knowledge": "@spiritagent/provider/model-knowledge",
  "spirit-provider-preset-ark": "@spiritagent/provider/presets/ark",
  "spirit-provider-preset-chat-completions": "@spiritagent/provider/presets/chat-completions",
  "spirit-provider-preset-messages": "@spiritagent/provider/presets/messages",
  "spirit-provider-preset-moonshot-files": "@spiritagent/provider/presets/moonshot-files",
  "spirit-provider-preset-openai-images": "@spiritagent/provider/presets/openai-images",
  "spirit-provider-preset-responses": "@spiritagent/provider/presets/responses",
  "spirit-provider-preset-stream-bridge": "@spiritagent/provider/presets/stream-bridge",
  "spirit-extension-sdk": "@spiritagent/extension-sdk",
  "spirit-extension-sdk-automation": "@spiritagent/extension-sdk/automation",
  "spirit-oauth": "@spiritagent/oauth",
  "ai-sdk-openai-compatible": "@ai-sdk/openai-compatible",
  "ai-sdk-openai": "@ai-sdk/openai",
  "ai-sdk-anthropic": "@ai-sdk/anthropic",
  "ai-sdk-google": "@ai-sdk/google",
  "ai-sdk-google-internal": "@ai-sdk/google/internal",
  "ai-sdk-provider": "@ai-sdk/provider",
  "ai-sdk-provider-utils": "@ai-sdk/provider-utils",
  "mcp-server": "@modelcontextprotocol/server",
  zod: "zod",
  "zod-v4": "zod/v4",
  "zod-v4-core": "zod/v4/core",
  "zod-v3": "zod/v3",
};

/**
 * Packages that may have nested version overrides under specific vendor SDKs
 * (e.g. google/google-vertex/cerebras). Only rewrite them to `../.shared/*`
 * when resolution points to the hoisted root copy.
 */
export const HOISTED_ONLY_SHARED_SPECIFIERS = new Set([
  "@ai-sdk/anthropic",
  "@ai-sdk/google",
  "@ai-sdk/google/internal",
  "@ai-sdk/openai-compatible",
  "@ai-sdk/provider",
  "@ai-sdk/provider-utils",
]);

/** Reverse map: package specifier -> relative runtime import from `extensions/<name>/index.mjs`. */
export const SHARED_PROVIDER_RUNTIME_SPECIFIERS = new Map(
  Object.entries(SHARED_PROVIDER_RUNTIME_ENTRIES).map(([chunkName, specifier]) => [
    specifier,
    `../.shared/${chunkName}.mjs`,
  ]),
);

function normalizePathForCompare(value) {
  const resolved = path.resolve(value);
  return isWin32 ? resolved.toLowerCase() : resolved;
}

export function packageNameForSpecifier(specifier) {
  const segments = specifier.split("/");
  if (specifier.startsWith("@")) {
    return segments.slice(0, 2).join("/");
  }
  return segments[0];
}

export function isInsideHoistedPackage(resolvedId, specifier, nodeModulesDir = hoistedNodeModules) {
  const cleanId = resolvedId.split("?", 1)[0];
  const pkgName = packageNameForSpecifier(specifier);
  const expectedDir = normalizePathForCompare(path.join(nodeModulesDir, ...pkgName.split("/")));
  const resolvedPath = normalizePathForCompare(cleanId);
  const rel = path.relative(expectedDir, resolvedPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Vite/Rolldown plugin rewriting shared runtime specifiers to external
 * `../.shared/<chunk>.mjs` imports for built-in provider and connector bundles.
 */
export function createSharedRuntimePlugin({ nodeModulesDir = hoistedNodeModules } = {}) {
  return {
    name: "spirit-shared-extension-runtime",
    enforce: "pre",
    async resolveId(source, importer) {
      const mapped = SHARED_PROVIDER_RUNTIME_SPECIFIERS.get(source);
      if (!mapped) {
        return null;
      }
      if (HOISTED_ONLY_SHARED_SPECIFIERS.has(source)) {
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (!resolved || !isInsideHoistedPackage(resolved.id, source, nodeModulesDir)) {
          return null;
        }
      }
      return { id: mapped, external: true };
    },
  };
}
