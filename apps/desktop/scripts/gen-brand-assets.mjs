/** Build platform icons, template tray images and the DMG background from the shared artwork. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { markSvg, SPIRIT_MARK_PATH } from "@spiritagent/brand/src/mark.js";
import { imagesToIco } from "png-to-ico";
import { readPNG } from "png-to-ico/lib/png.js";
import sharp from "sharp";

import { readProduct } from "../../../packages/product/scripts/generate.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");

const brandRoot = path.join(desktopRoot, "..", "..", "packages", "brand");
const brandAssetsDir = path.join(brandRoot, "assets");
const dmgBackgroundSvg = path.join(brandAssetsDir, "dmg-background.svg");

function appIconSources(quality) {
  const dir = quality === "dev" ? path.join(brandAssetsDir, "dev") : brandAssetsDir;
  return {
    light: path.join(dir, "app-icon-light.png"),
    dark: path.join(dir, "app-icon-dark.png"),
    apple: path.join(dir, "Spirit.icon"),
  };
}

export function expectedBrandAssetOutputs(rootDir = desktopRoot, platform = process.platform) {
  const outBuildDir = path.join(rootDir, "build");
  const outTrayDir = path.join(outBuildDir, "tray");
  const outputs = [
    path.join(outBuildDir, "icon.png"),
    path.join(outBuildDir, "icon-light.png"),
    path.join(outBuildDir, "icon.ico"),
    path.join(outTrayDir, "iconTemplate.png"),
    path.join(outTrayDir, "iconTemplate@2x.png"),
    path.join(outTrayDir, "tray-win-dark-taskbar-32.png"),
    path.join(outTrayDir, "tray-win-light-taskbar-32.png"),
    path.join(outBuildDir, "background.png"),
    path.join(outBuildDir, "background@2x.png"),
  ];
  if (platform === "darwin") {
    outputs.push(path.join(outBuildDir, "Spirit.icns"), path.join(outBuildDir, "Assets.car"));
  }
  return outputs;
}

function computeBrandAssetsStamp(icons, platform) {
  const inputFiles = [
    icons.light,
    icons.dark,
    dmgBackgroundSvg,
    path.join(brandRoot, "src", "mark.js"),
    fileURLToPath(import.meta.url),
  ];
  if (platform === "darwin") {
    const layers = path.join(icons.apple, "Assets");
    inputFiles.push(path.join(icons.apple, "icon.json"));
    for (const file of fs.readdirSync(layers).sort()) {
      inputFiles.push(path.join(layers, file));
    }
  }
  const hash = createHash("sha256");
  hash.update(`platform:${platform}\0`);
  for (const filePath of inputFiles) {
    hash.update(path.relative(brandRoot, filePath));
    hash.update("\0");
    hash.update(fs.readFileSync(filePath));
    hash.update("\0");
  }
  return { version: 1, platform, inputHash: hash.digest("hex") };
}

function isBrandAssetsUpToDate({ stampFile, expectedOutputs, stamp }) {
  if (!fs.existsSync(stampFile)) return false;
  if (!expectedOutputs.every((filePath) => fs.existsSync(filePath))) return false;
  try {
    const previous = JSON.parse(fs.readFileSync(stampFile, "utf8"));
    return (
      previous?.version === stamp.version &&
      previous?.platform === stamp.platform &&
      previous?.inputHash === stamp.inputHash
    );
  } catch {
    return false;
  }
}

const ICO_SIZES = [16, 32, 48, 256];
/** DMG background bottom white band: content area 380pt + 28pt = window 408pt */
const BG_BOTTOM_PAD = 28;

export function renderAppIcon(source, size) {
  const icon = sharp(source).resize(size);
  // The 32-unit outline covers only half a pixel at the smallest ICO size.
  if (size === 16) icon.sharpen();
  return icon.png().toBuffer();
}

async function genPackagerIcons(outBuildDir, icons) {
  // Launchers use the dark artwork. Running windows can select either appearance.
  const [dark, light, images] = await Promise.all([
    renderAppIcon(icons.dark, 512),
    renderAppIcon(icons.light, 512),
    Promise.all(ICO_SIZES.map(async (size) => readPNG(await renderAppIcon(icons.dark, size)))),
  ]);
  const ico = await imagesToIco(images);
  await Promise.all([
    writeFile(path.join(outBuildDir, "icon.png"), dark),
    writeFile(path.join(outBuildDir, "icon-light.png"), light),
    writeFile(path.join(outBuildDir, "icon.ico"), ico),
  ]);
}

// Both bundles need the named catalog for appearance switching and the ICNS for older systems.
async function genMacIcon({ rootDir, outBuildDir, platform, appleIcon }) {
  if (platform !== "darwin") return;
  const output = await mkdtemp(path.join(outBuildDir, "apple-icon-"));
  try {
    await execFileAsync("xcrun", [
      "actool",
      appleIcon,
      "--compile",
      output,
      "--output-partial-info-plist",
      path.join(output, "Info.plist"),
      "--app-icon",
      "Spirit",
      "--platform",
      "macosx",
      "--target-device",
      "mac",
      "--minimum-deployment-target",
      "12.0",
      "--output-format",
      "human-readable-text",
    ]);
    await Promise.all(
      ["Spirit.icns", "Assets.car"].map(async (file) => {
        const outPath = path.join(outBuildDir, file);
        await rename(path.join(output, file), outPath);
        console.log(`Wrote ${path.relative(rootDir, outPath)}`);
      }),
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

// The menu bar has a 22 pt slot. Keep the ink inside 16 pt and bias it slightly
// down and right to balance the empty space below the long upper edge.
export function menuBarTemplateSvg(scale) {
  const size = 22 * scale;
  const markScale = 0.0925;
  const stroke = 1.4;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 22 22">
    <path transform="translate(5.25 4.05) scale(${markScale})" d="${SPIRIT_MARK_PATH}"
      fill="none" stroke="black" stroke-width="${stroke / markScale}" stroke-linejoin="round"/>
  </svg>`;
}

async function genTrayIcons({ rootDir, outTrayDir }) {
  await mkdir(outTrayDir, { recursive: true });
  await rm(path.join(outTrayDir, "iconTemplate-32.png"), { force: true });
  const templateSpecs = [
    ["iconTemplate.png", 1],
    ["iconTemplate@2x.png", 2],
  ];
  const winSpecs = [
    ["tray-win-dark-taskbar-32.png", 32, "#ffffff"],
    ["tray-win-light-taskbar-32.png", 32, "#000000"],
  ];
  await Promise.all([
    ...templateSpecs.map(async ([fileName, scale]) => {
      const outPath = path.join(outTrayDir, fileName);
      await sharp(Buffer.from(menuBarTemplateSvg(scale)))
        .png()
        .toFile(outPath);
      console.log(`Wrote ${path.relative(rootDir, outPath)} (${22 * scale}x${22 * scale})`);
    }),
    ...winSpecs.map(async ([fileName, size, fill]) => {
      const outPath = path.join(outTrayDir, fileName);
      const height = Math.round(size * 0.82);
      const mark = await sharp(Buffer.from(markSvg(fill)), { density: 288 })
        .resize({ height })
        .png()
        .toBuffer();
      await sharp({ create: { width: size, height: size, channels: 4, background: "#0000" } })
        .composite([{ input: mark }])
        .png()
        .toFile(outPath);
      console.log(`Wrote ${path.relative(rootDir, outPath)} (${size}x${size})`);
    }),
  ]);
}

async function genDmgBackground({ rootDir, outBuildDir }) {
  const svg = await readFile(dmgBackgroundSvg);
  const specs = [
    ["background.png", 1],
    ["background@2x.png", 2],
  ];
  await Promise.all(
    specs.map(async ([fileName, scale]) => {
      const contentW = 540 * scale;
      const contentH = 380 * scale;
      const outPath = path.join(outBuildDir, fileName);
      // density 72 is the SVG native size; multiplying by scale renders sharply directly, avoiding rasterize-then-upscale
      const content = await sharp(svg, { density: 72 * scale })
        .png()
        .toBuffer();
      await sharp({
        create: {
          width: contentW,
          height: contentH + BG_BOTTOM_PAD * scale,
          channels: 3,
          background: "#ffffff",
        },
      })
        .composite([{ input: content, top: 0, left: 0 }])
        .png()
        .toFile(outPath);
      console.log(
        `Wrote ${path.relative(rootDir, outPath)} (${contentW}x${contentH + BG_BOTTOM_PAD * scale})`,
      );
    }),
  );
}

export async function generateBrandAssets({
  rootDir = desktopRoot,
  platform = process.platform,
  quality,
  force = false,
} = {}) {
  // This runs before the product package is built, including after a quality switch.
  const product = await readProduct(quality);
  const icons = appIconSources(product.quality);
  const outBuildDir = path.join(rootDir, "build");
  const outTrayDir = path.join(outBuildDir, "tray");
  const stampFile = path.join(outBuildDir, ".brand-assets-stamp.json");
  const stamp = computeBrandAssetsStamp(icons, platform);
  const expectedOutputs = expectedBrandAssetOutputs(rootDir, platform);

  if (!force && isBrandAssetsUpToDate({ stampFile, expectedOutputs, stamp })) {
    console.log("[brand-assets] already up to date");
    return { skipped: true, stamp };
  }

  await mkdir(outBuildDir, { recursive: true });
  // A failed quality switch can leave some outputs overwritten by the other build.
  await rm(stampFile, { force: true });
  await Promise.all([
    genPackagerIcons(outBuildDir, icons),
    genMacIcon({ rootDir, outBuildDir, platform, appleIcon: icons.apple }),
    genTrayIcons({ rootDir, outTrayDir }),
    genDmgBackground({ rootDir, outBuildDir }),
  ]);
  await writeFile(stampFile, `${JSON.stringify(stamp, null, 2)}\n`);
  return { skipped: false, stamp };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateBrandAssets();
}
