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

  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const declaration = JSON.parse(await readFile(path.join(root, "spirit-extension.json"), "utf8"));
  const extensionName = declaration.name ?? path.basename(root);

  const staticAssets = [...REQUIRED_ASSETS];
  if (options.iconSvg) {
    await writeFile(path.join(output, "icon.svg"), options.iconSvg);
  } else {
    staticAssets.push("icon.svg");
  }
  for (const name of OPTIONAL_ASSETS) {
    if (existsSync(path.join(root, name))) {
      staticAssets.push(name);
    }
  }
  for (const name of options.extraAssets ?? []) {
    if (!staticAssets.includes(name)) {
      staticAssets.push(name);
    }
  }

  for (const relativePath of staticAssets) {
    const destination = path.join(output, relativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, relativePath), destination);
  }

  await writeFile(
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
  );

  const localesRoot = path.join(root, "locales");
  const messages = {};
  if (existsSync(localesRoot)) {
    for (const fileName of (await readdir(localesRoot)).sort()) {
      if (!fileName.endsWith(".json")) continue;
      const locale = fileName.slice(0, -".json".length);
      messages[locale] = JSON.parse(await readFile(path.join(localesRoot, fileName), "utf8"));
    }
  }

  const dumpDir = path.join(output, ".spirit");
  await mkdir(dumpDir, { recursive: true });
  await writeFile(
    path.join(dumpDir, "extension.json"),
    `${JSON.stringify({ ...declaration, messages }, null, 2)}\n`,
  );

  const localeNames = Object.keys(messages);
  if (localeNames.length > 0) {
    const outputLocalesDir = path.join(output, "locales");
    await mkdir(outputLocalesDir, { recursive: true });
    for (const locale of localeNames) {
      await copyFile(
        path.join(localesRoot, `${locale}.json`),
        path.join(outputLocalesDir, `${locale}.json`),
      );
    }
  }

  return { root, output, declaration, messages };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  await emitConnectorExtension();
}
