/** Build platform icons, template tray images and the DMG background from the shared artwork. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { logoSvg, markSvg, SPIRIT_MARK_PATH } from "@spiritagent/brand/src/mark.js";
import { imagesToIco } from "png-to-ico";
import { readPNG } from "png-to-ico/lib/png.js";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");
const buildDir = path.join(desktopRoot, "build");
const trayDir = path.join(buildDir, "tray");

const brandRoot = path.join(desktopRoot, "..", "..", "packages", "brand");
const brandAssetsDir = path.join(brandRoot, "assets");
const appleIcon = path.join(brandAssetsDir, "Spirit.icon");
const dmgBackgroundSvg = path.join(brandAssetsDir, "dmg-background.svg");
const STAMP_FILE = path.join(buildDir, ".brand-assets-stamp.json");

const BRAND_INPUT_FILES = [
  dmgBackgroundSvg,
  path.join(appleIcon, "icon.json"),
  path.join(appleIcon, "Assets", "Arrow.svg"),
  path.join(brandRoot, "src", "mark.js"),
  fileURLToPath(import.meta.url),
];

export function expectedBrandAssetOutputs(rootDir = desktopRoot, platform = process.platform) {
  const outBuildDir = path.join(rootDir, "build");
  const outTrayDir = path.join(outBuildDir, "tray");
  const outputs = [
    path.join(outBuildDir, "icon.png"),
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

export function computeBrandAssetsStamp(
  inputFiles = BRAND_INPUT_FILES,
  platform = process.platform,
) {
  const hash = createHash("sha256");
  hash.update(`platform:${platform}\0`);
  for (const filePath of inputFiles) {
    hash.update(path.basename(filePath));
    hash.update("\0");
    hash.update(fs.readFileSync(filePath));
    hash.update("\0");
  }
  return { version: 1, platform, inputHash: hash.digest("hex") };
}

export function isBrandAssetsUpToDate({
  stampFile = STAMP_FILE,
  expectedOutputs = expectedBrandAssetOutputs(),
  stamp = computeBrandAssetsStamp(),
} = {}) {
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

function renderAppIconPng(size) {
  return sharp(Buffer.from(logoSvg({ size, theme: "dark" })))
    .png()
    .toBuffer();
}

async function genPackagerIcons() {
  const iconPngPath = path.join(buildDir, "icon.png");
  await sharp(await renderAppIconPng(512)).toFile(iconPngPath);
  console.log(`Wrote ${path.relative(desktopRoot, iconPngPath)} (512x512)`);

  const images = await Promise.all(
    ICO_SIZES.map(async (size) => readPNG(await renderAppIconPng(size))),
  );
  const ico = await imagesToIco(images);
  const iconIcoPath = path.join(buildDir, "icon.ico");
  fs.writeFileSync(iconIcoPath, ico);
  console.log(`Wrote ${path.relative(desktopRoot, iconIcoPath)} (${ICO_SIZES.join("/")})`);
}

// Both bundles need the named catalog for appearance switching and the ICNS for older systems.
function genMacIcon() {
  if (process.platform !== "darwin") return;
  const output = fs.mkdtempSync(path.join(buildDir, "apple-icon-"));
  try {
    execFileSync(
      "xcrun",
      [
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
      ],
      { stdio: "inherit" },
    );
    for (const file of ["Spirit.icns", "Assets.car"]) {
      fs.renameSync(path.join(output, file), path.join(buildDir, file));
    }
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

// The menu bar has a 22 pt slot. Keep the ink inside 16 pt and bias it slightly
// down and right to balance the empty space below the long upper edge.
export function menuBarTemplateSvg(scale) {
  const size = 22 * scale;
  const markScale = 0.0925;
  const stroke = 1.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 22 22">
    <path transform="translate(5.25 4.05) scale(${markScale})" d="${SPIRIT_MARK_PATH}"
      fill="none" stroke="black" stroke-width="${stroke / markScale}" stroke-linejoin="round"/>
  </svg>`;
}

async function genTrayIcons() {
  fs.mkdirSync(trayDir, { recursive: true });
  fs.rmSync(path.join(trayDir, "iconTemplate-32.png"), { force: true });
  for (const scale of [1, 2]) {
    const fileName = scale === 1 ? "iconTemplate.png" : "iconTemplate@2x.png";
    await sharp(Buffer.from(menuBarTemplateSvg(scale)))
      .png()
      .toFile(path.join(trayDir, fileName));
  }
  for (const [fileName, size, fill] of [
    ["tray-win-dark-taskbar-32.png", 32, "#ffffff"],
    ["tray-win-light-taskbar-32.png", 32, "#000000"],
  ]) {
    const outPath = path.join(trayDir, fileName);
    const height = Math.round(size * 0.82);
    const mark = await sharp(Buffer.from(markSvg(fill)), { density: 288 })
      .resize({ height })
      .png()
      .toBuffer();
    await sharp({ create: { width: size, height: size, channels: 4, background: "#0000" } })
      .composite([{ input: mark }])
      .png()
      .toFile(outPath);
    console.log(`Wrote ${path.relative(desktopRoot, outPath)} (${size}x${size})`);
  }
}

async function genDmgBackground() {
  const svg = fs.readFileSync(dmgBackgroundSvg);
  for (const [fileName, scale] of [
    ["background.png", 1],
    ["background@2x.png", 2],
  ]) {
    const contentW = 540 * scale;
    const contentH = 380 * scale;
    const outPath = path.join(buildDir, fileName);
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
      `Wrote ${path.relative(desktopRoot, outPath)} (${contentW}x${contentH + BG_BOTTOM_PAD * scale})`,
    );
  }
}

async function main() {
  const stamp = computeBrandAssetsStamp();
  if (isBrandAssetsUpToDate({ stamp })) {
    console.log("[brand-assets] already up to date");
    return;
  }
  fs.mkdirSync(buildDir, { recursive: true });
  await genPackagerIcons();
  genMacIcon();
  await genTrayIcons();
  await genDmgBackground();
  fs.writeFileSync(STAMP_FILE, `${JSON.stringify(stamp, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
