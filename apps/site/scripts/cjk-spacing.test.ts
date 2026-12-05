import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { product } from "@spiritagent/product";
import { messagesByLocale } from "../src/i18n/messages";
import { resolveDesktopTranslation } from "../src/lib/desktop-i18n-map";

const UNCONDITIONAL_CJK_PLACEHOLDER_SPACE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}] \{\{|\}\} [\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const STATIC_CJK_SPACING_VIOLATION =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}](?:[A-Za-z0-9`]|\/[A-Za-z0-9_-])|[A-Za-z0-9`][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function stripStaticExemptTokens(value: string): string {
  return value
    .replace(/\{\{[^{}]+\}\}/gu, " ")
    .replace(/\\[ntr]/gu, " ")
    .replace(/`[^`]+`/gu, "` `");
}

function flattenStrings(record: unknown, prefix = ""): Array<[string, string]> {
  if (typeof record === "string") {
    return [[prefix, record]];
  }
  if (!record || typeof record !== "object") {
    return [];
  }
  return Object.entries(record).flatMap(([key, value]) =>
    flattenStrings(value, prefix ? `${prefix}.${key}` : key),
  );
}

test("site unspaced CJK locale catalogs omit unconditional placeholder spaces", () => {
  for (const locale of ["zh-Hans-CN", "zh-Hant-TW", "ja"] as const) {
    const raw = JSON.parse(
      readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), "utf8"),
    );
    const violations = flattenStrings(raw)
      .filter(([, value]) => UNCONDITIONAL_CJK_PLACEHOLDER_SPACE.test(value))
      .map(([key, value]) => `${locale}:${key} = ${JSON.stringify(value)}`);
    assert.deepEqual(violations, []);
  }
});

test("site unspaced CJK locale catalogs include spaces at static CJK/Latin-or-digit boundaries", () => {
  for (const locale of ["zh-Hans-CN", "zh-Hant-TW", "ja"] as const) {
    const raw = JSON.parse(
      readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), "utf8"),
    );
    const violations = flattenStrings(raw)
      .filter(([, value]) => STATIC_CJK_SPACING_VIOLATION.test(stripStaticExemptTokens(value)))
      .map(([key, value]) => `${locale}:${key} = ${JSON.stringify(value)}`);
    assert.deepEqual(violations, []);
  }
});

test("hydrated site messages apply script-aware CJK spacing", () => {
  const zhCN = messagesByLocale["zh-Hans-CN"];
  assert.equal(zhCN.common.downloadForPlatform("macOS"), "下载 macOS 版本");
  assert.equal(zhCN.common.downloadForPlatform("桌面"), "下载桌面版本");
  assert.equal(zhCN.desktop.models.connectNamedProviderTitle("OpenAI"), "连接 OpenAI");
  assert.equal(zhCN.desktop.models.connectNamedProviderTitle("阿里云"), "连接阿里云");
  assert.equal(
    zhCN.desktop.previews.generatedWorkspaceDescription("Spirit"),
    "为落地页 Spirit 预览生成的模拟工作区。",
  );
  assert.equal(
    zhCN.desktop.previews.generatedWorkspaceDescription("桌面端"),
    "为落地页桌面端预览生成的模拟工作区。",
  );
  assert.equal(zhCN.desktop.shell.exited(1), "[已退出，代码 1]");
  assert.equal(zhCN.download.metaTitle, `下载 ${product.name}`);

  const ja = messagesByLocale.ja;
  assert.equal(ja.desktop.models.connectNamedProviderTitle("OpenAI"), "OpenAI に接続");
  assert.equal(ja.desktop.models.connectNamedProviderTitle("アリババ"), "アリババに接続");
  assert.equal(ja.common.downloadForPlatform("macOS"), "macOS 用にダウンロード");

  const ko = messagesByLocale.ko;
  assert.equal(ko.common.downloadForPlatform("macOS"), "macOS용 다운로드");
  assert.equal(ko.desktop.models.connectNamedProviderTitle("OpenAI"), "OpenAI 연결");
});

test("site desktop preview translator applies script-aware CJK spacing to shared desktop packs", () => {
  assert.equal(
    resolveDesktopTranslation("marketplace.seeMoreWithCount", "zh-Hans-CN", messagesByLocale["zh-Hans-CN"], {
      names: "小米、智谱 AI、自定义",
      count: 29,
    }),
    "查看小米、智谱 AI、自定义及另外 29 个",
  );
  assert.equal(
    resolveDesktopTranslation("marketplace.seeMoreWithCount", "zh-Hans-CN", messagesByLocale["zh-Hans-CN"], {
      names: "OpenAI、Anthropic",
      count: 29,
    }),
    "查看 OpenAI、Anthropic 及另外 29 个",
  );
  assert.equal(
    resolveDesktopTranslation("threadSidebar.removeWorkspaceConfirmDescription", "zh-Hans-CN", messagesByLocale["zh-Hans-CN"], {
      count: 2,
    }),
    `将从 ${product.name} 移除此工作区，并删除其中的线程。电脑上的文件不会删除。`,
  );
  assert.equal(
    resolveDesktopTranslation("threadSidebar.removeWorkspaceConfirmDescription", "ko", messagesByLocale.ko, {
      count: 2,
    }),
    `${product.name}에서 이 작업공간을 제거하고 스레드 2개를 삭제합니다. 컴퓨터의 파일은 삭제되지 않습니다.`,
  );
});
