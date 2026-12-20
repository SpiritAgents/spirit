import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateNotice } from "../../../scripts/generate-notice.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

export function generateSiteNotice() {
  return generateNotice({
    pkgRoot,
    productionOnly: true,
    recursive: true,
    excludePlatformSpecificPackages: true,
    extraNoticePaths: [path.join(pkgRoot, "public", "notice.md")],
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await generateSiteNotice();
}
