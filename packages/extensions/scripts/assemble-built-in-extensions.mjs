import { createHash } from "node:crypto";
import { constants as fsConstants, existsSync } from "node:fs";
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { product } from "@spiritagent/product";
import {
  buildMarketplaceEntryFromDump,
  parseExtensionDumpText,
  parseMarketplaceIndexText,
} from "@spiritagent/extension-toolkit";
import { buildBuiltInProviderRuntime } from "../../../scripts/extensions/build-provider-runtime.mjs";

const ASSEMBLY_CONCURRENCY = 16;

const hostRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionProjectsRoot = path.resolve(hostRoot, "../../extensions");
const providerProjectsRoot = path.join(extensionProjectsRoot, "providers");
const builtInRoot = path.join(hostRoot, "dist/resources/built-in");
const templatePath = path.join(builtInRoot, "marketplace.template.json");
const template = JSON.parse(await readFile(templatePath, "utf8"));
if (!Array.isArray(template.extensions)) {
  throw new Error(`${templatePath} is missing extensions[]`);
}

async function mapWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return [];
  const results = Array.from({ length: items.length });
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed && nextIndex < items.length) {
        const current = nextIndex;
        nextIndex += 1;
        try {
          results[current] = await worker(items[current], current);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  return results;
}

async function exists(targetPath) {
  try {
    await access(targetPath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBuiltInSourceDir(name) {
  const featurePath = path.join(extensionProjectsRoot, name, "dist/extension");
  const providerPath = path.join(providerProjectsRoot, name, "dist/extension");
  // A moved or removed project can leave an ignored dist/extension behind.
  const [hasFeature, hasProvider] = await Promise.all(
    [featurePath, providerPath].map(
      async (dir) =>
        (await exists(path.resolve(dir, "../../spirit-extension.json"))) && (await exists(dir)),
    ),
  );
  if (hasFeature && hasProvider) {
    throw new Error(
      `Built-in extension name collision: "${name}" exists in both extensions/ and extensions/providers/.`,
    );
  }
  if (hasProvider) {
    return { sourceDir: providerPath, isProviderTree: true };
  }
  if (hasFeature) {
    return { sourceDir: featurePath, isProviderTree: false };
  }
  throw new Error(
    `Built-in extension "${name}" is missing dist/extension in extensions/${name} or extensions/providers/${name}. Build it first.`,
  );
}

async function assertNoNativeAddons(dir, extensionName) {
  const entries = await readdir(dir, { withFileTypes: true });
  const subdirs = [];
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      subdirs.push(target);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".node")) {
      throw new Error(
        `Provider extension "${extensionName}" must not bundle native addon "${path.relative(dir, target)}".`,
      );
    }
  }
  if (subdirs.length > 0) {
    await Promise.all(subdirs.map((sub) => assertNoNativeAddons(sub, extensionName)));
  }
}

const seenNames = new Set();
for (const [offset, curation] of template.extensions.entries()) {
  if (
    curation === null ||
    typeof curation !== "object" ||
    typeof curation.name !== "string" ||
    !curation.name
  ) {
    throw new Error(`${templatePath} extensions[${offset}].name is missing`);
  }
  if (curation.name === ".shared") {
    throw new Error(`Reserved built-in extension name ".shared" in ${templatePath}.`);
  }
  if (seenNames.has(curation.name)) {
    throw new Error(`Duplicate built-in extension name "${curation.name}" in ${templatePath}.`);
  }
  seenNames.add(curation.name);
}

const prepared = await mapWithConcurrency(
  template.extensions,
  ASSEMBLY_CONCURRENCY,
  async (curation) => {
    const { sourceDir, isProviderTree } = await resolveBuiltInSourceDir(curation.name);
    const dump = parseExtensionDumpText(
      await readFile(path.join(sourceDir, ".spirit", "extension.json"), "utf8"),
    );
    const isProviderExtension =
      isProviderTree ||
      (dump.manifest.requestedCapabilities ?? []).includes("provider") ||
      dump.manifest.contributes?.providers !== undefined;
    if (isProviderExtension) {
      if ((dump.manifest.activationEvents ?? []).includes("onStartup")) {
        throw new Error(
          `Provider extension "${curation.name}" must not declare "onStartup" in activationEvents.`,
        );
      }
      await assertNoNativeAddons(sourceDir, curation.name);
    }

    return {
      target: { name: curation.name, sourceDir },
      entry: {
        ...buildMarketplaceEntryFromDump(dump, {
          source: curation.source,
        }),
        icon: curation.icon,
        ...(curation.featured === undefined ? {} : { featured: curation.featured }),
        ...(curation.defaultInstalled === undefined
          ? {}
          : { defaultInstalled: curation.defaultInstalled }),
      },
    };
  },
);

const resolvedTargets = prepared.map((item) => item.target);
const entries = prepared.map((item) => item.entry);

async function collectRelativeFilePaths(rootDir, prefix = "") {
  if (!existsSync(rootDir)) {
    return [];
  }
  const dirPath = prefix ? path.join(rootDir, ...prefix.split("/")) : rootDir;
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectRelativeFilePaths(rootDir, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

/** Keep identical to computeBuiltInEntryContentHash in src/built-in/extensions.ts. */
async function computeEntryContentHash(entry, registryRoot) {
  const relative = typeof entry.source === "string" ? entry.source : `extensions/${entry.name}`;
  const contentDir = path.join(registryRoot, ...relative.split("/"));
  const hash = createHash("sha256");
  hash.update("entry\0");
  hash.update(JSON.stringify(entry));
  hash.update("\0");
  if (entry.icon) {
    const iconPath = path.join(registryRoot, ...entry.icon.split("/"));
    if (existsSync(iconPath)) {
      hash.update("icon\0");
      hash.update(await readFile(iconPath));
      hash.update("\0");
    }
  }
  const files = await collectRelativeFilePaths(contentDir);
  const fileBuffers = await mapWithConcurrency(files, ASSEMBLY_CONCURRENCY, (relativePath) =>
    readFile(path.join(contentDir, ...relativePath.split("/"))),
  );
  for (let index = 0; index < files.length; index += 1) {
    hash.update("file\0");
    hash.update(files[index]);
    hash.update("\0");
    hash.update(fileBuffers[index]);
    hash.update("\0");
  }
  return hash.digest("hex");
}

const extensionsRoot = path.join(builtInRoot, "extensions");
await rm(extensionsRoot, { recursive: true, force: true });
await mkdir(extensionsRoot, { recursive: true });

await Promise.all([
  buildBuiltInProviderRuntime({ outDir: path.join(extensionsRoot, ".shared") }),
  mapWithConcurrency(resolvedTargets, ASSEMBLY_CONCURRENCY, async ({ name, sourceDir }) => {
    const dest = path.join(extensionsRoot, name);
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(sourceDir, dest, { recursive: true });
  }),
]);

const normalizedIndex = parseMarketplaceIndexText(
  JSON.stringify({ ...template, extensions: entries }),
);
const entriesWithHashes = await mapWithConcurrency(
  entries,
  ASSEMBLY_CONCURRENCY,
  async (entry, index) => ({
    ...entry,
    contentHash: await computeEntryContentHash(normalizedIndex.extensions[index], builtInRoot),
  }),
);

const indexPath = path.join(builtInRoot, product.workspaceDataFolderName, "marketplace.json");
await mkdir(path.dirname(indexPath), { recursive: true });
await writeFile(
  indexPath,
  `${JSON.stringify({ ...template, extensions: entriesWithHashes }, null, 2)}\n`,
);
