#!/usr/bin/env node
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_ASSETS = ["README.md", "LICENSE"];
const OPTIONAL_ASSETS = ["mcp.json", "hooks.json", "AGENTS.md"];
const DEFAULT_AUTHOR = { name: "Spirit", email: "hi@spirit.dev", url: "https://spirit.dev" };
const DEFAULT_HOMEPAGE = "https://spirit.dev";

export async function emitConnectorExtension(options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const output = path.resolve(options.outputDir ?? path.join(root, "dist/extension"));
  await mkdir(output, { recursive: true });

  const [pkgRaw, declarationRaw] = await Promise.all([
    readFile(path.join(root, "package.json"), "utf8"),
    readFile(path.join(root, "spirit-extension.json"), "utf8"),
  ]);
  const pkg = JSON.parse(pkgRaw);
  const declaration = JSON.parse(declarationRaw);
  const extensionName = declaration.name ?? path.basename(root);
  if (options.modelOptions) {
    const { modelOptions } = await import(pathToFileURL(path.join(root, options.modelOptions)).href);
    for (const definition of declaration.manifest.contributes.modelCapabilities) {
      const schema = modelOptions[definition.id];
      if (!schema) throw new Error(`No options schema for ${definition.id}.`);
      definition.optionsSchema = schema;
    }
  }

  const localesRoot = path.join(root, "locales");
  const messages = {};
  let loadedLocales = [];
  if (existsSync(localesRoot)) {
    const localeFiles = (await readdir(localesRoot))
      .filter((fileName) => fileName.endsWith(".json"))
      .sort();
    loadedLocales = await Promise.all(
      localeFiles.map(async (fileName) => ({
        locale: fileName.slice(0, -".json".length),
        fileName,
        content: await readFile(path.join(localesRoot, fileName), "utf8"),
      })),
    );
    for (const { locale, content } of loadedLocales) {
      messages[locale] = JSON.parse(content);
    }
  }

  const staticAssets = [...REQUIRED_ASSETS];
  /** @type {Array<() => Promise<unknown>>} */
  const writeTasks = [];
  if (options.iconSvg) {
    writeTasks.push(() => writeFile(path.join(output, "icon.svg"), options.iconSvg));
  } else {
    staticAssets.push("icon.svg");
  }
  for (const name of OPTIONAL_ASSETS) {
    if (existsSync(path.join(root, name))) {
      staticAssets.push(name);
    }
  }
  for (const name of options.extraAssets ?? []) {
    if (options.iconSvg && name === "icon.svg") {
      continue;
    }
    if (!staticAssets.includes(name)) {
      staticAssets.push(name);
    }
  }

  for (const relativePath of staticAssets) {
    writeTasks.push(async () => {
      const destination = path.join(output, relativePath);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(path.join(root, relativePath), destination);
    });
  }

  writeTasks.push(() =>
    writeFile(
      path.join(output, "package.json"),
      `${JSON.stringify(
        {
          name: extensionName,
          version: declaration.version ?? pkg.version ?? "1.0.0",
          type: "module",
          main: "index.mjs",
          license: pkg.license ?? "MIT",
          author: declaration.author ?? DEFAULT_AUTHOR,
          homepage: declaration.homepage ?? DEFAULT_HOMEPAGE,
        },
        null,
        2,
      )}\n`,
    ),
  );

  const dumpDir = path.join(output, ".spirit");
  const dirsToCreate = [dumpDir];
  const outputLocalesDir = path.join(output, "locales");
  if (loadedLocales.length > 0) {
    dirsToCreate.push(outputLocalesDir);
    for (const { fileName, content } of loadedLocales) {
      writeTasks.push(() => writeFile(path.join(outputLocalesDir, fileName), content));
    }
  }
  writeTasks.push(() =>
    writeFile(
      path.join(dumpDir, "extension.json"),
      `${JSON.stringify({ ...declaration, messages }, null, 2)}\n`,
    ),
  );

  await Promise.all(dirsToCreate.map((dir) => mkdir(dir, { recursive: true })));
  await Promise.all(writeTasks.map((task) => task()));
  return { root, output, declaration, messages };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  await emitConnectorExtension({ modelOptions: process.argv[2] });
}
