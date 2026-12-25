import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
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
 * Bundle shared built-in extension runtime modules into a single deduplicated ESM directory
 * (`built-in/extensions/.shared/`) and emit a `.content-hash` digest for O(1) startup sync.
 */
export async function buildBuiltInProviderRuntime({ outDir }) {
  const input = {};
  const virtualPrefix = "virtual:spirit-shared-entry:";
  for (const [chunkName, specifier] of Object.entries(SHARED_PROVIDER_RUNTIME_ENTRIES)) {
    input[chunkName] = `${virtualPrefix}${specifier}`;
  }

  // Ordered anchors cover hoisted SDKs, provider-only SDKs, and connector workspace packages.
  const importerAnchors = [
    path.join(repoRoot, "extensions", "providers", "openai", "package.json"),
    path.join(repoRoot, "extensions", "providers", "google", "package.json"),
    path.join(repoRoot, "extensions", "exa", "package.json"),
    path.join(repoRoot, "extensions", "automation", "package.json"),
    path.join(repoRoot, "packages", "extensions", "package.json"),
  ];

  await rm(outDir, { recursive: true, force: true });
  await build({
    configFile: false,
    root: repoRoot,
    logLevel: "warn",
    resolve: {
      conditions: ["module", "node", "development|production"],
      mainFields: ["module", "main"],
    },
    plugins: [
      {
        name: "spirit-shared-runtime-virtual-entries",
        enforce: "pre",
        async resolveId(id, importer) {
          const idx = id.indexOf(virtualPrefix);
          if (idx >= 0) {
            return `\0${id.slice(idx)}`;
          }
          if (importer && importer.startsWith(`\0${virtualPrefix}`)) {
            for (const anchor of importerAnchors) {
              const resolved = await this.resolve(id, anchor, { skipSelf: true });
              if (resolved) {
                return resolved;
              }
            }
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
        platform: "node",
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

  // The SDK pins DNS results using a lazily required transport. Resolve the
  // SDK's own version and ship it alongside the ESM chunks. Release packaging
  // prunes node_modules, so the installer restores that name during staging.
  const providerUtils = createRequire(import.meta.url).resolve("@ai-sdk/provider-utils", {
    paths: importerAnchors.map((anchor) => path.dirname(anchor)),
  });
  await build({
    configFile: false,
    root: repoRoot,
    logLevel: "warn",
    build: {
      target: "node24",
      outDir: path.join(outDir, "node-dependencies"),
      minify: true,
      lib: {
        entry: { undici: createRequire(providerUtils).resolve("undici") },
        formats: ["cjs"],
        fileName: (_format, name) => `${name}/index.js`,
      },
      rolldownOptions: {
        platform: "node",
        external: [/^node:/, ...builtinModules],
      },
    },
  });

  const files = await collectRelativeFiles(outDir);
  const contents = await Promise.all(
    files.map((rel) => readFile(path.join(outDir, ...rel.split("/")))),
  );
  const hash = createHash("sha256");
  for (let i = 0; i < files.length; i += 1) {
    hash.update("file\0");
    hash.update(files[i]);
    hash.update("\0");
    hash.update(contents[i]);
    hash.update("\0");
  }
  const digest = hash.digest("hex");
  await writeFile(path.join(outDir, ".content-hash"), `${digest}\n`, "utf8");
  return digest;
}
