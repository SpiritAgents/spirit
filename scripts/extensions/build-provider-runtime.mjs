import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { SHARED_PROVIDER_RUNTIME_ENTRIES } from "./provider-runtime-entries.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function collectRelativeFiles(rootDir, prefix = "") {
  const dir = prefix ? path.join(rootDir, ...prefix.split("/")) : rootDir;
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
  const files = [];
  for (const entry of entries) {
    if (entry.name === ".content-hash") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectRelativeFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

/**
 * Bundle shared provider runtime modules into a single deduplicated ESM directory
 * (`built-in/extensions/.shared/`) and emit a `.content-hash` digest for O(1) startup sync.
 */
export async function buildBuiltInProviderRuntime({ outDir }) {
  const input = {};
  const virtualPrefix = "virtual:spirit-shared-entry:";
  for (const [chunkName, specifier] of Object.entries(SHARED_PROVIDER_RUNTIME_ENTRIES)) {
    input[chunkName] = `${virtualPrefix}${specifier}`;
  }

  const importerAnchor = path.join(repoRoot, "extensions", "providers", "openai", "package.json");

  await rm(outDir, { recursive: true, force: true });
  await build({
    configFile: false,
    root: repoRoot,
    logLevel: "warn",
    plugins: [
      {
        name: "spirit-shared-runtime-virtual-entries",
        enforce: "pre",
        resolveId(id, importer) {
          const idx = id.indexOf(virtualPrefix);
          if (idx >= 0) {
            return `\0${id.slice(idx)}`;
          }
          if (importer && importer.startsWith(`\0${virtualPrefix}`)) {
            return this.resolve(id, importerAnchor, { skipSelf: true });
          }
          return null;
        },
        load(id) {
          if (id.startsWith(`\0${virtualPrefix}`)) {
            const specifier = id.slice(1 + virtualPrefix.length);
            return `export * from ${JSON.stringify(specifier)};\n`;
          }
          return null;
        },
      },
    ],
    build: {
      target: "node24",
      outDir,
      emptyOutDir: true,
      minify: true,
      rolldownOptions: {
        input,
        external: [/^node:/, ...builtinModules],
        preserveEntrySignatures: "exports-only",
        output: {
          format: "es",
          entryFileNames: "[name].mjs",
          chunkFileNames: "chunks/[name]-[hash].mjs",
        },
      },
    },
  });

  const files = await collectRelativeFiles(outDir);
  const hash = createHash("sha256");
  for (const rel of files) {
    hash.update("file\0");
    hash.update(rel);
    hash.update("\0");
    hash.update(await readFile(path.join(outDir, ...rel.split("/"))));
    hash.update("\0");
  }
  const digest = hash.digest("hex");
  await writeFile(path.join(outDir, ".content-hash"), `${digest}\n`, "utf8");
  return digest;
}
