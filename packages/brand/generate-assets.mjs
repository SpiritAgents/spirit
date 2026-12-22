import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { logoSvg, markSvg } from "./src/mark.js";

for (const [file, svg] of [
  ["assets/mark-black.svg", markSvg("#000")],
  ["assets/mark-white.svg", markSvg("#fff")],
  ["assets/logo-light.svg", logoSvg({ theme: "light" })],
  ["assets/logo-dark.svg", logoSvg({ theme: "dark" })],
  ["../../extensions/spirit/icon.svg", logoSvg()],
]) {
  writeFileSync(new URL(file, import.meta.url), svg);
}

for (const theme of ["light", "dark"]) {
  const file = `app-icon-${theme}.png`;
  const source = fileURLToPath(new URL(`assets/${file}`, import.meta.url));
  const icon = await sharp(source).resize(64).png().toBuffer();
  for (const app of ["site", "web"]) {
    writeFileSync(new URL(`../../apps/${app}/public/${file}`, import.meta.url), icon);
  }
}
