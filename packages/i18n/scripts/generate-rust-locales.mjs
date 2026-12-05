import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";

const defaultRepoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const generatorRelativePath = "packages/i18n/scripts/generate-rust-locales.mjs";
const localesRelativeDir = "packages/i18n/src/cli-locales";

async function writeChanged(filePath, value) {
  try {
    if ((await readFile(filePath, "utf8")) === value) return;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, value, "utf8");
  await rename(temporary, filePath);
}

const placeholders = (value) =>
  typeof value === "string"
    ? [...value.matchAll(/%\{([A-Za-z0-9_]+)\}/gu)].map((match) => match[1]).sort()
    : [];

export async function generateRustLocales({ outDir, root = defaultRepoRoot }) {
  const sourceDir = path.join(root, localesRelativeDir);
  const resolvedOutDir = path.resolve(outDir);
  const files = (await readdir(sourceDir)).filter((file) => file.endsWith(".json")).sort();
  if (files.length === 0) {
    throw new Error(`No CLI locale JSON files found in ${sourceDir}`);
  }

  const resources = [];
  for (const file of files) {
    const raw = await readFile(path.join(sourceDir, file));
    const value = JSON.parse(raw.toString("utf8"));
    resources.push({ file, raw, value });
  }

  const english = resources.find((entry) => entry.file === "en-US.json");
  if (!english) {
    throw new Error(`Missing canonical en-US.json in ${sourceDir}`);
  }
  const expectedKeys = Object.keys(english.value).sort();

  for (const { file, value } of resources) {
    const keys = Object.keys(value).sort();
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) {
      throw new Error(`CLI locale key mismatch: ${file}`);
    }
    for (const key of expectedKeys) {
      const expected = placeholders(english.value[key]);
      if (JSON.stringify(placeholders(value[key])) !== JSON.stringify(expected)) {
        throw new Error(`CLI locale interpolation mismatch: ${file} ${key}`);
      }
    }
  }

  const inputsHash = createHash("sha256");
  inputsHash
    .update(generatorRelativePath)
    .update("\0")
    .update(await readFile(path.join(root, generatorRelativePath)))
    .update("\0");
  for (const { file, raw } of resources) {
    inputsHash.update(`${localesRelativeDir}/${file}`).update("\0").update(raw).update("\0");
  }

  const outputsHash = createHash("sha256");
  const rendered = [];
  for (const { file, value } of resources) {
    const ymlName = file.replace(/\.json$/u, ".yml");
    const content = YAML.stringify(value);
    outputsHash.update(ymlName).update("\0").update(Buffer.from(content, "utf8")).update("\0");
    rendered.push({ ymlName, content });
  }

  const stamp = `${inputsHash.digest("hex")}\n${outputsHash.digest("hex")}\n`;

  await mkdir(resolvedOutDir, { recursive: true });
  const expectedYmlFiles = new Set(rendered.map((entry) => entry.ymlName));
  for (const existing of await readdir(resolvedOutDir)) {
    if (existing.endsWith(".yml") && !expectedYmlFiles.has(existing)) {
      await rm(path.join(resolvedOutDir, existing), { force: true });
    }
  }

  for (const { ymlName, content } of rendered) {
    await writeChanged(path.join(resolvedOutDir, ymlName), content);
  }
  await writeChanged(path.join(resolvedOutDir, "inputs.sha256"), stamp);

  return { outDir: resolvedOutDir, files: rendered.map((entry) => entry.ymlName), stamp };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const outDirIndex = args.indexOf("--out-dir");
  if (outDirIndex < 0 || !args[outDirIndex + 1]) {
    throw new Error("Usage: generate-rust-locales.mjs --out-dir <directory>");
  }
  await generateRustLocales({ outDir: args[outDirIndex + 1] });
}
