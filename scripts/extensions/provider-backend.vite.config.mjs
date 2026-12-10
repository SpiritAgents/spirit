import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";
import {
  HOISTED_ONLY_SHARED_SPECIFIERS,
  SHARED_PROVIDER_RUNTIME_SPECIFIERS,
} from "./provider-runtime-entries.mjs";

const providerRoot = process.cwd();
const repoRoot = path.resolve(import.meta.dirname, "../..");
const hoistedNodeModules = path.join(repoRoot, "node_modules");
const isWin32 = process.platform === "win32";

function normalizePathForCompare(value) {
  const resolved = path.resolve(value);
  return isWin32 ? resolved.toLowerCase() : resolved;
}

function isInsideHoistedPackage(resolvedId, specifier) {
  const cleanId = resolvedId.split("?", 1)[0];
  const expectedDir = normalizePathForCompare(path.join(hoistedNodeModules, ...specifier.split("/")));
  const resolvedPath = normalizePathForCompare(cleanId);
  const rel = path.relative(expectedDir, resolvedPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function rewriteSharedProviderRuntime() {
  return {
    name: "spirit-shared-provider-runtime",
    enforce: "pre",
    async resolveId(source, importer) {
      const mapped = SHARED_PROVIDER_RUNTIME_SPECIFIERS.get(source);
      if (!mapped) {
        return null;
      }
      if (HOISTED_ONLY_SHARED_SPECIFIERS.has(source)) {
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (!resolved || !isInsideHoistedPackage(resolved.id, source)) {
          return null;
        }
      }
      return { id: mapped, external: true };
    },
  };
}

export default defineConfig({
  root: providerRoot,
  plugins: [rewriteSharedProviderRuntime()],
  build: {
    target: "node24",
    outDir: path.join(providerRoot, "dist/extension"),
    emptyOutDir: true,
    minify: true,
    lib: {
      entry: path.join(providerRoot, "src/extension.ts"),
      formats: ["es"],
      fileName: () => "index.mjs",
    },
    rolldownOptions: {
      platform: "node",
      external: [/^node:/, ...builtinModules],
    },
  },
});
