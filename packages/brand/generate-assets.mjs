import { writeFileSync } from "node:fs";
import { logoSvg, markSvg } from "./src/mark.js";

for (const [file, svg] of [
  ["assets/mark-black.svg", markSvg("#000")],
  ["assets/mark-white.svg", markSvg("#fff")],
  ["assets/logo-light.svg", logoSvg({ theme: "light" })],
  ["assets/logo-dark.svg", logoSvg({ theme: "dark" })],
  ["../../extensions/spirit/icon.svg", logoSvg()],
  ["../../apps/web/public/favicon.svg", logoSvg({ size: 16, rounded: true })],
  ["../../apps/site/public/favicon.svg", logoSvg({ size: 16, rounded: true, theme: "light" })],
  ["../../apps/site/public/favicon-dark.svg", logoSvg({ size: 16, rounded: true, theme: "dark" })],
]) {
  writeFileSync(new URL(file, import.meta.url), svg);
}
