import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import hostI18n from "./host.js";
import { defaultResources } from "./resources.js";

const originalLocaleEnv = {
  LC_ALL: process.env.LC_ALL,
  LC_MESSAGES: process.env.LC_MESSAGES,
  LANG: process.env.LANG,
};

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(originalLocaleEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

function setLocaleEnv(tag: string): void {
  process.env.LC_ALL = tag;
  process.env.LC_MESSAGES = tag;
  process.env.LANG = tag;
}

test("host i18n switches locales lazily on demand and falls back to en-US for unknown tags", async () => {
  const previousLanguage = hostI18n.language;
  try {
    await hostI18n.changeLanguage("en-US");
    const enLabel = hostI18n.t("titleBar.file");
    assert.equal(enLabel, "File");

    await hostI18n.changeLanguage("ja");
    assert.equal(hostI18n.hasResourceBundle("ja", "translation"), true);
    const jaLabel = hostI18n.t("titleBar.file");
    assert.notEqual(jaLabel, enLabel);

    await hostI18n.changeLanguage("zh-Hans-CN");
    assert.equal(hostI18n.hasResourceBundle("zh-Hans-CN", "translation"), true);
    const zhLabel = hostI18n.t("titleBar.file");
    assert.notEqual(zhLabel, enLabel);

    // Unknown locale gracefully falls back to en-US without throwing.
    await hostI18n.changeLanguage("xx-ZZ");
    assert.equal(hostI18n.t("titleBar.file"), enLabel);
  } finally {
    await hostI18n.changeLanguage(previousLanguage);
  }
});

test("host i18n loads only en-US at startup on English systems and lazy-loads other locales", async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US"] });
  setLocaleEnv("en_US.UTF-8");
  const { default: freshI18n } = await import("./host.js");

  assert.deepEqual(Object.keys(freshI18n.store?.data ?? {}).sort(), ["en-US"]);
  assert.equal(freshI18n.t("titleBar.file"), "File");

  await freshI18n.changeLanguage("de");
  assert.deepEqual(Object.keys(freshI18n.store?.data ?? {}).sort(), ["de", "en-US"]);
  assert.notEqual(freshI18n.t("titleBar.file"), "File");
});

test("host i18n synchronously loads only en-US plus active locale on non-English systems", async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { language: "zh-CN", languages: ["zh-CN"] });
  setLocaleEnv("zh_CN.UTF-8");
  const { default: freshI18n } = await import("./host.js");

  assert.deepEqual(Object.keys(freshI18n.store?.data ?? {}).sort(), ["en-US", "zh-Hans-CN"]);
  assert.notEqual(freshI18n.t("titleBar.file"), "File");

  await freshI18n.changeLanguage("fr");
  assert.deepEqual(Object.keys(freshI18n.store?.data ?? {}).sort(), ["en-US", "fr", "zh-Hans-CN"]);
  assert.notEqual(freshI18n.t("titleBar.file"), "File");
});

test("host i18n isolates its en-US resource bundle from shared defaultResources", async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US"] });
  setLocaleEnv("en_US.UTF-8");
  const { default: freshI18n } = await import("./host.js");

  assert.notEqual(freshI18n.store?.data?.["en-US"], defaultResources["en-US"]);
  freshI18n.removeResourceBundle("en-US", "translation");
  assert.ok("translation" in defaultResources["en-US"]);
  assert.equal(
    (defaultResources["en-US"].translation as { titleBar?: { file?: string } }).titleBar?.file,
    "File",
  );
});
