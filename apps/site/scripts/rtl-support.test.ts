import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import sharp from "sharp";
import { tsImport } from "tsx/esm/api";

import type * as ConfigModule from "../src/i18n/config";
import type * as OgArabicModule from "../src/lib/og/arabic";
import type * as OgFontsModule from "../src/lib/og/fonts";
import type * as OgTemplatesModule from "../src/lib/og/templates";

const { getLocaleDirection, isRtlLocale, matchLocaleFromLanguageTag } = (await import(
  new URL("../src/i18n/config.ts", import.meta.url).href
)) as typeof ConfigModule;

const { shapeRtlLineForSatori } = (await import(
  new URL("../src/lib/og/arabic.ts", import.meta.url).href
)) as typeof OgArabicModule;

const { loadOgFonts, stripGsubToSfnt } = (await import(
  new URL("../src/lib/og/fonts.ts", import.meta.url).href
)) as typeof OgFontsModule;

const { renderOgImage } = (await tsImport(
  "../src/lib/og/templates.tsx",
  import.meta.url,
)) as typeof OgTemplatesModule;

test("regional Arabic tags resolve to the supported locale", () => {
  assert.equal(matchLocaleFromLanguageTag("ar-SA"), "ar");
  assert.equal(matchLocaleFromLanguageTag("ar_EG"), "ar");
});

test("loadOgFonts loads Noto Sans Arabic for ar locale without replacement glyphs", async () => {
  const sample = "مستندات Spirit";
  const fontSet = await loadOgFonts(sample, "ar");
  assert.equal(fontSet.text, sample);
  assert.ok(fontSet.fontFamily.includes("Noto Sans Arabic"));
  assert.ok(fontSet.fontFamily.includes("Inter"));
  assert.ok(fontSet.fonts.length >= 2);
  assert.ok(
    fontSet.fonts.some((font) => font.name === "Noto Sans Arabic" && font.data.byteLength > 0),
  );
});

test("isRtlLocale and getLocaleDirection recognize BCP 47 RTL languages and scripts", () => {
  for (const tag of [
    "ar",
    "ar-SA",
    "ar_EG",
    "ar_SA.UTF-8",
    "AR-AE",
    "he",
    "he-IL",
    "iw",
    "fa",
    "fa-IR",
    "ur",
    "ur-PK",
    "ps",
    "sd",
    "ug",
    "yi",
    "dv",
    "ckb",
    "syr",
    "nqo",
    "az-Arab",
    "ku-Arab-IQ",
    "pa-Arab",
    "en-Hebr",
  ]) {
    assert.equal(isRtlLocale(tag), true, `${tag} should be RTL`);
    assert.equal(getLocaleDirection(tag), "rtl", `${tag} direction should be rtl`);
  }

  for (const tag of [
    null,
    undefined,
    "",
    "   ",
    "en",
    "en-US",
    "fr-FR",
    "zh-Hans-CN",
    "az-Latn",
    "ar-Latn",
    "en-u-arab",
  ]) {
    assert.equal(isRtlLocale(tag), false, `${String(tag)} should be LTR`);
    assert.equal(getLocaleDirection(tag), "ltr", `${String(tag)} direction should be ltr`);
  }
});

test("stripGsubToSfnt unpacks Noto Sans Arabic WOFF to a valid GSUB-free SFNT", () => {
  const woffPath = new URL(
    "../../../node_modules/@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-400-normal.woff",
    import.meta.url,
  );
  const woff = readFileSync(woffPath);
  const origFlavor = woff.readUInt32BE(4);
  const origNumTables = woff.readUInt16BE(12);

  const sfnt = stripGsubToSfnt(woff);
  assert.equal(sfnt.readUInt32BE(0), origFlavor);
  const outNumTables = sfnt.readUInt16BE(4);
  assert.equal(outNumTables, origNumTables - 1);

  const tags: string[] = [];
  for (let i = 0; i < outNumTables; i += 1) {
    tags.push(sfnt.toString("ascii", 12 + i * 16, 16 + i * 16));
  }
  assert.equal(tags.includes("GSUB"), false, "GSUB table must be omitted");
  for (const required of ["cmap", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "name", "post"]) {
    assert.ok(tags.includes(required), `SFNT missing required table ${required}`);
  }
  assert.deepEqual(tags, [...tags].sort());

  let fontChecksum = 0;
  for (let offset = 0; offset < sfnt.byteLength; offset += 4) {
    fontChecksum = (fontChecksum + sfnt.readUInt32BE(offset)) >>> 0;
  }
  assert.equal(fontChecksum, 0xb1b0afba, "head.checkSumAdjustment should balance SFNT checksum");

  assert.throws(() => stripGsubToSfnt(Buffer.from("not-a-woff")), /valid WOFF/);
});

test("shapeRtlLineForSatori shapes Arabic letters, ligatures, marks, BiDi runs, and brackets", () => {
  // Contextual joining + visual LTR reversal ("تنزيل")
  assert.equal(shapeRtlLineForSatori("تنزيل"), "\uFEDE\uFEF3\uFEB0\uFEE8\uFE97");

  // All 8 Lam-Alef ligatures (isolated after non-left-joining, final after left-joining)
  assert.equal(shapeRtlLineForSatori("لآ"), "\uFEF5");
  assert.equal(shapeRtlLineForSatori("بلآ"), "\uFEF6\uFE91");
  assert.equal(shapeRtlLineForSatori("لأ"), "\uFEF7");
  assert.equal(shapeRtlLineForSatori("بلأ"), "\uFEF8\uFE91");
  assert.equal(shapeRtlLineForSatori("لإ"), "\uFEF9");
  assert.equal(shapeRtlLineForSatori("بلإ"), "\uFEFA\uFE91");
  assert.equal(shapeRtlLineForSatori("لا"), "\uFEFB");
  assert.equal(shapeRtlLineForSatori("بلا"), "\uFEFC\uFE91");
  assert.equal(shapeRtlLineForSatori("الأدوات"), "\uFE95\uFE8D\uFEED\uFEA9\uFEF7\uFE8D");

  // Transparent combining marks skipped for joining checks and placed before base glyph visually
  assert.equal(
    shapeRtlLineForSatori("المزوّدون"),
    "\uFEE5\uFEED\uFEA9\u0651\uFEED\uFEB0\uFEE4\uFEDF\uFE8D",
  );
  assert.equal(
    shapeRtlLineForSatori("بُعد"),
    "\uFEAA\uFECC\u064F\uFE91",
    "damma is transparent to ba-ain joining and precedes shaped ba in visual LTR order",
  );

  // Tatweel preserves joining on both sides
  assert.equal(shapeRtlLineForSatori("كـتاب"), "\uFE8F\uFE8E\uFE98\u0640\uFEDB");

  // Multi-word RTL ordering reverses words visually
  const quickstart = shapeRtlLineForSatori("البدء السريع");
  assert.equal(quickstart, `${shapeRtlLineForSatori("السريع")} ${shapeRtlLineForSatori("البدء")}`);

  // Mixed BiDi keeps single- and multi-word LTR runs intact in visual order
  assert.equal(shapeRtlLineForSatori("تثبيت CLI"), `CLI ${shapeRtlLineForSatori("تثبيت")}`);
  assert.equal(
    shapeRtlLineForSatori("إعداد Spirit Desktop CLI"),
    `Spirit Desktop CLI ${shapeRtlLineForSatori("إعداد")}`,
  );
  assert.equal(shapeRtlLineForSatori("CLI"), "CLI");
  assert.equal(shapeRtlLineForSatori("Desktop"), "Desktop");
  assert.equal(shapeRtlLineForSatori("MCP"), "MCP");

  // Paired ASCII brackets mirror around visually reordered RTL/LTR runs
  assert.equal(
    shapeRtlLineForSatori("الوضع (التجريبي)"),
    `(${shapeRtlLineForSatori("التجريبي")}) ${shapeRtlLineForSatori("الوضع")}`,
  );
  assert.equal(shapeRtlLineForSatori("تثبيت [CLI]"), `[CLI] ${shapeRtlLineForSatori("تثبيت")}`);
  assert.equal(shapeRtlLineForSatori("خيار {a}"), `{a} ${shapeRtlLineForSatori("خيار")}`);

  // Multi-line inputs shape each line independently
  assert.equal(
    shapeRtlLineForSatori("تثبيت CLI\nالبدء السريع"),
    `${shapeRtlLineForSatori("تثبيت CLI")}\n${shapeRtlLineForSatori("البدء السريع")}`,
  );
});

test("renderOgImage renders valid 1200x630 PNGs for home, Arabic section, and docs OG routes", async () => {
  const cases: Parameters<typeof renderOgImage>[0][] = [
    { kind: "home", locale: "en-US", path: "", alt: "Spirit" },
    { kind: "home", locale: "ar", path: "", alt: "Spirit" },
    { kind: "section", locale: "ar", path: "download", title: "تنزيل" },
    { kind: "detail", locale: "ar", path: "docs/agent/tools", title: "الأدوات", groups: ["الوكيل"] },
  ];

  for (const model of cases) {
    const response = await renderOgImage(model);
    assert.equal(response.status, 200, `${model.path} should return HTTP 200`);
    assert.match(response.headers.get("content-type") ?? "", /image\/png/);

    const buffer = Buffer.from(await response.arrayBuffer());
    const metadata = await sharp(buffer).metadata();
    assert.equal(metadata.format, "png");
    assert.equal(metadata.width, 1200, `${model.path} PNG width should be 1200`);
    assert.equal(metadata.height, 630, `${model.path} PNG height should be 630`);
  }
});
