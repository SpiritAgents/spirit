import { mkdirSync, writeFileSync } from "node:fs";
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

for (const [sourceDir, targets] of [
  ["assets", ["site/public", "web/public"]],
  ["assets/dev", ["web/public-dev"]],
]) {
  for (const theme of ["light", "dark"]) {
    const file = `app-icon-${theme}.png`;
    const source = fileURLToPath(new URL(`${sourceDir}/${file}`, import.meta.url));
    const icon = await sharp(source).resize(64).png().toBuffer();
    for (const target of targets) {
      const dir = new URL(`../../apps/${target}/`, import.meta.url);
      mkdirSync(dir, { recursive: true });
      writeFileSync(new URL(file, dir), icon);
    }
  }
}
