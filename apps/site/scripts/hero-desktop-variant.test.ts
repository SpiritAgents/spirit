import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import type * as HeroDesktopVariantModule from "../src/lib/hero-desktop-variant";

const { DEFAULT_HERO_DESKTOP_VARIANT, HERO_DESKTOP_VARIANTS, isHeroDesignModeVariant } =
  (await import(
    new URL("../src/lib/hero-desktop-variant.ts", import.meta.url).href
  )) as typeof HeroDesktopVariantModule;

test("hero desktop variant defaults deterministically to agent mode", () => {
  assert.equal(DEFAULT_HERO_DESKTOP_VARIANT, "agent");
  assert.deepEqual(HERO_DESKTOP_VARIANTS, ["agent", "designMode"]);
  assert.equal(isHeroDesignModeVariant(DEFAULT_HERO_DESKTOP_VARIANT), false);
  assert.equal(isHeroDesignModeVariant("designMode"), true);
});

test("all 11 site locales define hero preview mode switcher labels", () => {
  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const files = readdirSync(localesDir).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 11);

  for (const file of files) {
    const parsed = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as {
      hero?: Record<string, unknown>;
    };
    const hero = parsed.hero ?? {};
    for (const key of ["previewModeAria", "previewModeAgent", "previewModeDesign"]) {
      assert.equal(typeof hero[key], "string", `${file} missing hero.${key}`);
      assert.ok((hero[key] as string).trim().length > 0, `${file} empty hero.${key}`);
    }
  }
});
