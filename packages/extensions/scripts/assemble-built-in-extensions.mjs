import { constants as fsConstants } from "node:fs";
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { product } from "@spiritagent/product";
import {
  buildMarketplaceEntryFromDump,
  parseExtensionDumpText,
} from "@spiritagent/extension-toolkit";

const hostRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionProjectsRoot = path.resolve(hostRoot, "../../extensions");
const providerProjectsRoot = path.join(extensionProjectsRoot, "providers");
const builtInRoot = path.join(hostRoot, "dist/resources/built-in");
const templatePath = path.join(builtInRoot, "marketplace.template.json");
const template = JSON.parse(await readFile(templatePath, "utf8"));
if (!Array.isArray(template.extensions)) {
  throw new Error(`${templatePath} is missing extensions[]`);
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
  const [hasFeature, hasProvider] = await Promise.all([exists(featurePath), exists(providerPath)]);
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
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await assertNoNativeAddons(target, extensionName);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".node")) {
      throw new Error(
        `Provider extension "${extensionName}" must not bundle native addon "${path.relative(dir, target)}".`,
      );
    }
  }
}

const resolvedTargets = [];
const seenNames = new Set();
const entries = [];
for (const [offset, curation] of template.extensions.entries()) {
  if (
    curation === null ||
    typeof curation !== "object" ||
    typeof curation.name !== "string" ||
    !curation.name
  ) {
    throw new Error(`${templatePath} extensions[${offset}].name is missing`);
  }
  if (seenNames.has(curation.name)) {
    throw new Error(`Duplicate built-in extension name "${curation.name}" in ${templatePath}.`);
  }
  seenNames.add(curation.name);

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

  resolvedTargets.push({ name: curation.name, sourceDir });
  entries.push({
    ...buildMarketplaceEntryFromDump(dump, {
      source: curation.source,
      reviewStatus: curation.reviewStatus,
    }),
    icon: curation.icon,
    ...(curation.featured === undefined ? {} : { featured: curation.featured }),
    ...(curation.defaultInstalled === undefined
      ? {}
      : { defaultInstalled: curation.defaultInstalled }),
  });
}

const extensionsRoot = path.join(builtInRoot, "extensions");
await rm(extensionsRoot, { recursive: true, force: true });

for (const { name, sourceDir } of resolvedTargets) {
  const dest = path.join(extensionsRoot, name);
  await mkdir(path.dirname(dest), { recursive: true });
  await cp(sourceDir, dest, { recursive: true });
}

const indexPath = path.join(builtInRoot, product.workspaceDataFolderName, "marketplace.json");
await mkdir(path.dirname(indexPath), { recursive: true });
await writeFile(indexPath, `${JSON.stringify({ ...template, extensions: entries }, null, 2)}\n`);
