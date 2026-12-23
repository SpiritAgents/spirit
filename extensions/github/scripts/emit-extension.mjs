import path from "node:path";
import { emitConnectorExtension } from "../../../scripts/extensions/emit-connector-extension.mjs";

await emitConnectorExtension({
  root: path.resolve(import.meta.dirname, ".."),
  extraAssets: ["icons/github.svg"],
});
