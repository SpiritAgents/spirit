import assert from "node:assert/strict";
import { test } from "vitest";

import {
  matchLocaleTag,
  resolveUiLocalePreference,
  SYSTEM_LANGUAGE,
} from "@spiritagent/i18n/ui-locale";

test("matchLocaleTag maps common OS tags onto installed packs", () => {
  assert.equal(matchLocaleTag("en"), "en-US");
  assert.equal(matchLocaleTag("en-US"), "en-US");
  assert.equal(matchLocaleTag("en_GB"), "en-US");
  assert.equal(matchLocaleTag("zh-CN"), "zh-Hans-CN");
  assert.equal(matchLocaleTag("zh-Hans-CN"), "zh-Hans-CN");
  assert.equal(matchLocaleTag("zh-TW"), "zh-Hant-TW");
  assert.equal(matchLocaleTag("zh-Hant-TW"), "zh-Hant-TW");
  assert.equal(matchLocaleTag("zh-HK"), "zh-Hant-TW");
  assert.equal(matchLocaleTag("ja-JP"), "ja");
  assert.equal(matchLocaleTag("pt"), "pt-BR");
  assert.equal(matchLocaleTag("pt-BR"), "pt-BR");
  assert.equal(matchLocaleTag("ar"), "ar");
  assert.equal(matchLocaleTag("ar-SA"), "ar");
  assert.equal(matchLocaleTag("ar-EG"), "ar");
  assert.equal(matchLocaleTag("ar_AE"), "ar");
  assert.equal(matchLocaleTag("it-IT"), undefined);
});

test("resolveUiLocalePreference follows system unless an installed language is stored", () => {
  assert.equal(resolveUiLocalePreference("zh-Hans-CN", ["en-US"]), "zh-Hans-CN");
  assert.equal(resolveUiLocalePreference("en-US", ["zh-Hans-CN"]), "en-US");
  assert.equal(resolveUiLocalePreference("ar", ["en-US"]), "ar");
  assert.equal(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ja-JP"]), "ja");
  assert.equal(resolveUiLocalePreference(SYSTEM_LANGUAGE, ["ar-SA"]), "ar");
  assert.equal(resolveUiLocalePreference(undefined, ["de-DE"]), "de");
  assert.equal(resolveUiLocalePreference(undefined, ["ar-EG"]), "ar");
  assert.equal(resolveUiLocalePreference("", ["ko-KR"]), "ko");
});
