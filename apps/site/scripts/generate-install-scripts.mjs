import { readFileSync } from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readProduct } from "../../../packages/product/scripts/generate.mjs";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const installDir = join(root, "scripts", "install");
const publicDir = join(root, "public");

const sh = (value) => value.replaceAll("'", "'\"'\"'");
const ps = (value) => value.replaceAll("'", "''");

export async function generateInstallScripts() {
  const product = await readProduct();
  const regexName = product.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  let changed = false;
  function render(sourceName, destName) {
    const source = readFileSync(join(installDir, sourceName), "utf8");
    const quote = sourceName.endsWith(".ps1") ? ps : sh;
    const rendered = source
      .replaceAll("__PRODUCT_NAME__", product.name)
      .replaceAll("__WEBSITE_ORIGIN__", product.websiteOrigin)
      .replaceAll("__PRODUCT_NAME_QUOTED__", quote(product.name))
      .replaceAll("__PRODUCT_NAME_REGEX_QUOTED__", quote(regexName))
      .replaceAll("__DOWNLOAD_ORIGIN_QUOTED__", quote(product.downloadOrigin));
    if (writeFileIfChanged(join(publicDir, destName), rendered, "utf8")) {
      changed = true;
    }
  }

  render("install.sh", "install");
  render("install.ps1", "install.ps1");

  if (changed) {
    console.log(`Generated public/install and public/install.ps1 (${product.quality})`);
  } else {
    console.log(`Install scripts up to date (${product.quality})`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await generateInstallScripts();
}
