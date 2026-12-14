import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import sharp from "sharp";
import { tsImport } from "tsx/esm/api";

import type * as ConfigModule from "../src/i18n/config";
import type * as OgArabicModule from "../src/lib/og/arabic";
import type * as OgFontsModule from "../src/lib/og/fonts";
import type * as OgLayoutModule from "../src/lib/og/layout";
import type * as OgTemplatesModule from "../src/lib/og/templates";

const {
  getLocaleDirection,
  getLocaleLabel,
  getOgLocale,
  isRtlLocale,
  matchLocaleFromLanguageTag,
  SUPPORTED_LOCALES,
} = (await import(new URL("../src/i18n/config.ts", import.meta.url).href)) as typeof ConfigModule;

const { shapeRtlLineForSatori } = (await import(
  new URL("../src/lib/og/arabic.ts", import.meta.url).href
)) as typeof OgArabicModule;

const { loadOgFonts, stripGsubToSfnt } = (await import(
  new URL("../src/lib/og/fonts.ts", import.meta.url).href
)) as typeof OgFontsModule;

const { getOgTemplateLayout } = (await import(
  new URL("../src/lib/og/layout.ts", import.meta.url).href
)) as typeof OgLayoutModule;

const { renderOgImage } = (await tsImport(
  "../src/lib/og/templates.tsx",
  import.meta.url,
)) as typeof OgTemplatesModule;

test("supported site locales include Arabic (RTL) alongside 10 LTR locales", () => {
  assert.equal(SUPPORTED_LOCALES.length, 11);
  assert.ok(SUPPORTED_LOCALES.includes("ar"));
  assert.equal(getOgLocale("ar"), "ar_AR");
  assert.equal(getLocaleLabel("ar"), "العربية");
  assert.equal(matchLocaleFromLanguageTag("ar"), "ar");
  assert.equal(matchLocaleFromLanguageTag("ar-SA"), "ar");
  assert.equal(matchLocaleFromLanguageTag("ar_EG"), "ar");

  for (const locale of SUPPORTED_LOCALES) {
    const expectedRtl = locale === "ar";
    assert.equal(isRtlLocale(locale), expectedRtl, `${locale} RTL expectation mismatch`);
    assert.equal(
      getLocaleDirection(locale),
      expectedRtl ? "rtl" : "ltr",
      `${locale} direction mismatch`,
    );
  }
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

test("proxy matcher and CSS include Arabic locale routing and system font stack", () => {
  const proxySource = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  for (const entry of ['"/ar"', '"/ar/"', '"/ar/download"', '"/ar/download/"']) {
    assert.ok(proxySource.includes(entry), `proxy.ts matcher missing ${entry}`);
  }

  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  assert.match(css, /html:lang\(ar\)\s*\{[\s\S]*Noto Sans Arabic/);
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

test("getOgTemplateLayout returns mirrored anchors and alignment for RTL", () => {
  assert.deepEqual(getOgTemplateLayout("ltr"), {
    direction: "ltr",
    sectionFlexDirection: "row",
    logoAnchor: { left: 46 },
    contentAnchor: { left: 61 },
    contentAlignItems: "flex-start",
    textAlign: "left",
  });

  assert.deepEqual(getOgTemplateLayout("rtl"), {
    direction: "rtl",
    sectionFlexDirection: "row-reverse",
    logoAnchor: { right: 46 },
    contentAnchor: { right: 61 },
    contentAlignItems: "flex-end",
    textAlign: "right",
  });
});

test("root layouts, providers, CSS, and LTR-isolated previews wire RTL infrastructure cleanly", () => {
  const localeLayout = readFileSync(new URL("../app/[locale]/layout.tsx", import.meta.url), "utf8");
  assert.match(localeLayout, /dir=\{dir\}/);

  const docsLayout = readFileSync(
    new URL("../app/[locale]/docs/layout.tsx", import.meta.url),
    "utf8",
  );
  assert.match(docsLayout, /<RootProvider[\s\S]*dir=\{dir\}/);

  const appProviders = readFileSync(
    new URL("../src/components/app-providers.tsx", import.meta.url),
    "utf8",
  );
  assert.match(appProviders, /Direction\.DirectionProvider\s+dir=\{dir\}/);

  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  assert.match(css, /html\[dir="rtl"\][\s\S]*letter-spacing:\s*0;/);
  assert.match(
    css,
    /\[data-docs-layout\]\s+\.prose\s+:not\(pre\)\s*>\s*code\s*\{[\s\S]*direction:\s*ltr;[\s\S]*unicode-bidi:\s*isolate;/,
  );

  const copyInstallButton = readFileSync(
    new URL("../src/components/download-copy-install-button.tsx", import.meta.url),
    "utf8",
  );
  assert.match(copyInstallButton, /ref=\{viewportRef\}[\s\S]*dir="ltr"/);

  const terminalTab = readFileSync(
    new URL("../src/components/workspace-terminal-tab.tsx", import.meta.url),
    "utf8",
  );
  assert.match(terminalTab, /ref=\{containerRef\}[\s\S]*dir="ltr"/);
});

test("LandingCodeCompletionDemo keeps physical left anchoring for its LTR editor shell", () => {
  const trioScaffold = readFileSync(
    new URL("../src/components/landing-trio-scaffold.tsx", import.meta.url),
    "utf8",
  );
  const demoTagMatch = trioScaffold.match(/<LandingCodeCompletionDemo\b[^>]*>/);
  assert.ok(demoTagMatch, "LandingCodeCompletionDemo tag should exist");
  const demoTag = demoTagMatch[0];
  assert.match(demoTag, /\bleft-5\b/);
  assert.match(demoTag, /\bsm:left-6\b/);
  assert.doesNotMatch(demoTag, /\b(?:sm:)?start-[56]\b/);
  assert.doesNotMatch(demoTag, /\b(?:rtl:)?origin-top-/);
});

test("LandingEditFileLineDeltaBadge isolates +/- counts in LTR", () => {
  const deltaBadge = readFileSync(
    new URL("../src/components/landing-edit-file-line-delta-badge.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    deltaBadge,
    /export function LandingEditFileLineDeltaBadge[\s\S]*?return\s*\(\s*<span\s+dir="ltr"/,
  );
});

test("OG templates keep direction on text leaves only and omit flex-container double flips", () => {
  const templates = readFileSync(new URL("../src/lib/og/templates.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(templates, /export\s*\{[^}]*getOgTemplateLayout/);

  const styleObjects = [...templates.matchAll(/style=\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]);
  assert.ok(styleObjects.length >= 4, "expected OG style objects");
  for (const styleBody of styleObjects) {
    if (/display:\s*"flex"/.test(styleBody)) {
      assert.doesNotMatch(
        styleBody,
        /\bdirection:/,
        "OG flex containers must not combine direction with manual mirroring",
      );
    }
  }

  const directionLeaves = templates.match(/direction:\s*layout\.direction/g) ?? [];
  assert.equal(
    directionLeaves.length,
    3,
    "only section title, doc titleStyle, and eyebrow leaves set direction",
  );
});

test("workspace preview panels isolate filenames and git branch names in LTR", () => {
  const filesPanel = readFileSync(
    new URL("../src/components/workspace-files-panel.tsx", import.meta.url),
    "utf8",
  );
  const entryNameSpans =
    filesPanel.match(/<span\s+dir="ltr"[^>]*>\s*\{entry\.name\}\s*<\/span>/g) ?? [];
  assert.equal(entryNameSpans.length, 3, 'all three entry.name spans should set dir="ltr"');
  assert.match(
    filesPanel,
    /<span\s+dir="ltr"[^>]*>\s*\{plan\.path\.split\([^)]*\)\.pop\(\)\s*\?\?\s*plan\.path\}\s*<\/span>/,
  );
  assert.match(filesPanel, /<span\s+dir="ltr"[^>]*>\s*\{rootLabel\}\s*<\/span>/);

  const planPreview = readFileSync(
    new URL("../src/components/workspace-plan-preview-tab.tsx", import.meta.url),
    "utf8",
  );
  const planFileNameSpans =
    planPreview.match(/<span\s+dir="ltr"[^>]*>\s*\{planFileName\}\s*<\/span>/g) ?? [];
  assert.equal(planFileNameSpans.length, 2, 'both planFileName spans should set dir="ltr"');

  const gitPreview = readFileSync(
    new URL("../src/components/workspace-git-preview-tab.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    gitPreview,
    /<p\s+dir="ltr"\s+className=\{`[^`]*\btext-start\b[^`]*`\}\s*>\s*\{branch\}\s*<\/p>/,
  );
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
  assert.equal(shapeRtlLineForSatori("الأوضاع"), "\uFEC9\uFE8E\uFEBF\uFEED\uFEF7\uFE8D");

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

test("renderOgImage renders valid 1200x630 PNGs for Arabic section and docs OG routes", async () => {
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cases: Parameters<typeof renderOgImage>[0][] = [
    { kind: "section", locale: "ar", path: "download", title: "تنزيل" },
    { kind: "section", locale: "ar", path: "docs", title: "المستندات" },
    { kind: "detail", locale: "ar", path: "docs/agent/modes", title: "الأوضاع", groups: ["الوكيل"] },
    { kind: "detail", locale: "ar", path: "docs/providers", title: "المزوّدون", groups: [] },
    {
      kind: "detail",
      locale: "ar",
      path: "docs/customize/remote-control",
      title: "التحكم عن بُعد",
      groups: ["التخصيص"],
    },
    { kind: "detail", locale: "ar", path: "docs/quickstart", title: "البدء السريع", groups: [] },
    {
      kind: "detail",
      locale: "ar",
      path: "docs/install/cli",
      title: "تثبيت CLI",
      groups: ["التثبيت"],
    },
  ];

  for (const model of cases) {
    const response = await renderOgImage(model);
    assert.equal(response.status, 200, `${model.path} should return HTTP 200`);
    assert.match(response.headers.get("content-type") ?? "", /image\/png/);

    const buffer = Buffer.from(await response.arrayBuffer());
    assert.ok(buffer.byteLength > 0, `${model.path} PNG buffer should be non-empty`);
    assert.ok(
      buffer.subarray(0, pngMagic.byteLength).equals(pngMagic),
      `${model.path} output should start with PNG magic bytes`,
    );

    const metadata = await sharp(buffer).metadata();
    assert.equal(metadata.width, 1200, `${model.path} PNG width should be 1200`);
    assert.equal(metadata.height, 630, `${model.path} PNG height should be 630`);
  }
});
