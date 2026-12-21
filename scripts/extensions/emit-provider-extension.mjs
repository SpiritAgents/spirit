#!/usr/bin/env node
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const output = path.join(root, "dist/extension");
const dumpDir = path.join(output, ".spirit");
await mkdir(dumpDir, { recursive: true });

const [pkgRaw, declarationRaw, localeEntries] = await Promise.all([
  readFile(path.join(root, "package.json"), "utf8"),
  readFile(path.join(root, "spirit-extension.json"), "utf8"),
  readdir(path.join(root, "locales")),
]);
const pkg = JSON.parse(pkgRaw);
const declaration = JSON.parse(declarationRaw);
const extensionName = path.basename(root);

const staticAssets = ["README.md", "LICENSE", "icon.svg", "provider-icon.svg"];
if (existsSync(path.join(root, "mcp.json"))) {
  staticAssets.push("mcp.json");
}

const localesRoot = path.join(root, "locales");
const localeFiles = localeEntries.filter((fileName) => fileName.endsWith(".json")).sort();

const [loadedLocales] = await Promise.all([
  Promise.all(
    localeFiles.map(async (fileName) => ({
      locale: fileName.slice(0, -".json".length),
      data: JSON.parse(await readFile(path.join(localesRoot, fileName), "utf8")),
    })),
  ),
  ...staticAssets.map((name) => copyFile(path.join(root, name), path.join(output, name))),
  writeFile(
    path.join(output, "package.json"),
    `${JSON.stringify(
      {
        name: extensionName,
        version: pkg.version ?? "1.0.0",
        type: "module",
        main: "index.mjs",
        license: "MIT",
        author: { name: "Spirit", email: "hi@spirit.dev", url: "https://spirit.dev" },
        homepage: "https://spirit.dev",
      },
      null,
      2,
    )}\n`,
  ),
]);

const messages = {};
for (const { locale, data } of loadedLocales) {
  messages[locale] = data;
}

await writeFile(
  path.join(dumpDir, "extension.json"),
  `${JSON.stringify({ ...declaration, messages }, null, 2)}\n`,
);
