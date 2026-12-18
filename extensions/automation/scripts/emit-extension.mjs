import { Clock } from "@spiritagent/icons/clock";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emitConnectorExtension } from "../../../scripts/extensions/emit-connector-extension.mjs";

const clock = renderToStaticMarkup(
  createElement(Clock, { x: 15, y: 15, size: 70, strokeWidth: 1.75 }),
);
await emitConnectorExtension({
  iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <style>svg{color:#000}rect{fill:#fff}@media(prefers-color-scheme:dark){svg{color:#fff}rect{fill:#000}}</style>
  <rect width="100" height="100"/>
  ${clock}
</svg>\n`,
});
