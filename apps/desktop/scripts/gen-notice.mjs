import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateNotice } from "../../../scripts/generate-notice.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

await generateNotice({
  pkgRoot,
  // Desktop ships the compiled Web renderer, including its bundled UI dependencies.
  additionalPackageRoots: [path.resolve(pkgRoot, "../web")],
});
