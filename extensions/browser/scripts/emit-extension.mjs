import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Globe } from "lucide-react";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { emitConnectorExtension } from "../../../scripts/extensions/emit-connector-extension.mjs";

const root = path.resolve(import.meta.dirname, "..");
const { output } = await emitConnectorExtension({ root });

await mkdir(path.join(output, "icons"), { recursive: true });
await writeFile(
  path.join(output, "icons/browser.svg"),
  `${renderToStaticMarkup(createElement(Globe, { strokeWidth: 1.75, stroke: "black" }))}\n`,
);
