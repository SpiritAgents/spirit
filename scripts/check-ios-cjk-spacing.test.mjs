import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkXcstringsCatalog,
  isUnspacedCjkLocale,
  stripManualCjkSpaces,
} from "./check-ios-cjk-spacing.mjs";

test("isUnspacedCjkLocale matches Chinese and Japanese locales but excludes Korean and Latin", () => {
  assert.equal(isUnspacedCjkLocale("zh-Hans"), true);
  assert.equal(isUnspacedCjkLocale("zh-Hans-CN"), true);
  assert.equal(isUnspacedCjkLocale("zh-Hant"), true);
  assert.equal(isUnspacedCjkLocale("ja"), true);
  assert.equal(isUnspacedCjkLocale("ja-JP"), true);
  assert.equal(isUnspacedCjkLocale("ko"), false);
  assert.equal(isUnspacedCjkLocale("en"), false);
  assert.equal(isUnspacedCjkLocale("de"), false);
});

test("stripManualCjkSpaces removes CJK boundary spaces while preserving Latin word spaces and punctuation", () => {
  assert.equal(stripManualCjkSpaces("1 次探索"), "1次探索");
  assert.equal(stripManualCjkSpaces("%lld 次探索"), "%lld次探索");
  assert.equal(stripManualCjkSpaces("已连接 %@ 账号"), "已连接%@账号");
  assert.equal(stripManualCjkSpaces("已连接 %1$@ 的 %2$lld 个设备"), "已连接%1$@的%2$lld个设备");
  assert.equal(stripManualCjkSpaces("Liquid Glass 卡片"), "Liquid Glass卡片");
  assert.equal(stripManualCjkSpaces("系统化排查 Bug：先列假设"), "系统化排查Bug：先列假设");
  assert.equal(
    stripManualCjkSpaces("开启自主循环，直至 finish_task 或手动关闭"),
    "开启自主循环，直至finish_task或手动关闭",
  );
  assert.equal(stripManualCjkSpaces("Dream 読み取り中"), "Dream読み取り中");
  assert.equal(stripManualCjkSpaces("a 啊 b"), "a啊b");
  assert.equal(stripManualCjkSpaces("100 ms"), "100 ms");
  assert.equal(stripManualCjkSpaces("读取 · README.md"), "读取 · README.md");
});

test("checkXcstringsCatalog checks direct values and plural variations, ignoring comments and non-CJK locales", () => {
  const catalog = {
    sourceLanguage: "en",
    strings: {
      "demo.label": {
        comment: "Developer comment with Bug 间距 should be ignored",
        localizations: {
          en: { stringUnit: { state: "translated", value: "1 Explored" } },
          ko: { stringUnit: { state: "translated", value: "2개 탐색됨 등" } },
          "zh-Hans": { stringUnit: { state: "translated", value: "1 次探索" } },
          ja: {
            variations: {
              plural: {
                other: { stringUnit: { state: "translated", value: "%lld 件探索" } },
              },
            },
          },
        },
      },
    },
  };

  const violations = checkXcstringsCatalog(catalog, "apps/ios/Spirit/Localizable.xcstrings");
  assert.equal(violations.length, 2);
  assert.deepEqual(
    violations.map((v) => ({ key: v.key, locale: v.locale, suggested: v.suggested })),
    [
      { key: "demo.label", locale: "zh-Hans", suggested: "1次探索" },
      { key: "demo.label", locale: "ja.plural.other", suggested: "%lld件探索" },
    ],
  );

  checkXcstringsCatalog(catalog, "apps/ios/Spirit/Localizable.xcstrings", { mutate: true });
  assert.equal(catalog.strings["demo.label"].localizations["zh-Hans"].stringUnit.value, "1次探索");
  assert.equal(
    catalog.strings["demo.label"].localizations.ja.variations.plural.other.stringUnit.value,
    "%lld件探索",
  );
  assert.equal(
    catalog.strings["demo.label"].comment,
    "Developer comment with Bug 间距 should be ignored",
  );
});
