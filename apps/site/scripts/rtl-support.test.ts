import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type * as ConfigModule from "../src/i18n/config";
import type * as OgLayoutModule from "../src/lib/og/layout";

const { getLocaleDirection, isRtlLocale, SUPPORTED_LOCALES } = (await import(
  new URL("../src/i18n/config.ts", import.meta.url).href
)) as typeof ConfigModule;

const { getOgTemplateLayout } = (await import(
  new URL("../src/lib/og/layout.ts", import.meta.url).href
)) as typeof OgLayoutModule;

test("all existing supported site locales resolve to LTR", () => {
  assert.equal(SUPPORTED_LOCALES.length, 10);
  for (const locale of SUPPORTED_LOCALES) {
    assert.equal(isRtlLocale(locale), false, `${locale} should be LTR`);
    assert.equal(getLocaleDirection(locale), "ltr", `${locale} direction should be ltr`);
  }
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
