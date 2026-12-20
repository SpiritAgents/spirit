import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateProductContent } from "../../../scripts/product/generate-content.mjs";
import { generateInstallScripts } from "./generate-install-scripts.mjs";
import { generateSiteNotice } from "./generate-notice.mjs";
import { generateOAuthClient } from "./generate-oauth-client.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const siteRoot = join(scriptsDir, "..");
const require = createRequire(import.meta.url);

function runMarkdownCompanionsWithTsx() {
  const tsxCliPath = require.resolve("tsx/cli");
  const scriptPath = join(scriptsDir, "generate-markdown-companions.mjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCliPath, scriptPath], {
      cwd: siteRoot,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`generate-markdown-companions.mjs exited with code ${code}`));
      }
    });
  });
}

const [contentOutputs] = await Promise.all([
  generateProductContent({ scope: "site" }),
  generateOAuthClient(),
  generateSiteNotice(),
  generateInstallScripts(),
  runMarkdownCompanionsWithTsx(),
]);

console.log(`Checked/generated ${contentOutputs.length} product content files (site).`);
