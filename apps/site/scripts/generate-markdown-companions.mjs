import path, { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { renderDownloadMarkdown, renderSiteMarkdown } from "../src/content/site-document.ts";
import { SUPPORTED_LOCALES } from "../src/i18n/config.ts";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "public");

export function generateMarkdownCompanions() {
  let written = 0;
  for (const locale of SUPPORTED_LOCALES) {
    const homeDir = join(publicDir, locale);
    if (writeFileIfChanged(join(homeDir, "index.md"), renderSiteMarkdown(locale), "utf8")) {
      written += 1;
    }

    const downloadDir = join(homeDir, "download");
    if (writeFileIfChanged(join(downloadDir, "index.md"), renderDownloadMarkdown(locale), "utf8")) {
      written += 1;
    }
  }

  if (written > 0) {
    console.log(
      `Generated ${written} markdown companion file(s) across ${SUPPORTED_LOCALES.length} locales`,
    );
  } else {
    console.log(`Markdown companions up to date (${SUPPORTED_LOCALES.length} locales)`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  generateMarkdownCompanions();
}
