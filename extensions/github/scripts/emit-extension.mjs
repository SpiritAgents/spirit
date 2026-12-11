import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GitPullRequest } from "lucide-react";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { emitConnectorExtension } from "../../../scripts/extensions/emit-connector-extension.mjs";

const root = path.resolve(import.meta.dirname, "..");
const { output } = await emitConnectorExtension({
  root,
  extraAssets: ["icons/github.svg"],
});

await writeFile(
  path.join(output, "icons/pull-request.svg"),
  `${renderToStaticMarkup(createElement(GitPullRequest, { strokeWidth: 1.75, stroke: "black" }))}\n`,
);
