import assert from "node:assert/strict";
import i18next from "i18next";
import { test } from "vitest";

import { cjkSpacingPlugin, installCjkInterpolationSpacing } from "./cjk-interpolation.js";

function createTestI18n() {
  const instance = i18next.createInstance();
  instance.use(cjkSpacingPlugin).init({
    lng: "zh-Hans-CN",
    fallbackLng: "en-US",
    interpolation: {
      escapeValue: false,
      defaultVariables: { product: { name: "Spirit", workspaceDataFolderName: ".spirit" } },
    },
    resources: {
      "zh-Hans-CN": {
        translation: {
          seeMore: "查看{{names}}及另外{{count}}个",
          connect: "连接{{provider}}",
          deleteFile: "是否允许{{product.name}}删除{{path}}？",
          shell: "是否允许{{product.name}} {{reason}}？",
          defaultRule: "默认{{product.workspaceDataFolderName}}/AGENTS.md",
          quoted: "删除“{{name}}”？",
          nested: "结果：{{value}}",
        },
      },
      ja: {
        translation: {
          seeMore: "{{names}}と他{{count}}件を表示",
          connect: "{{provider}}に接続",
        },
      },
      ko: {
        translation: {
          seeMore: "{{names}} 외 {{count}}개 보기",
          particle: "시스템 트레이에 {{product.name}}을 표시합니다.",
          branch: "브랜치 {{branch}}에 열린 끌어오기 요청이 없습니다.",
        },
      },
      "en-US": {
        translation: {
          seeMore: "See {{names}} and {{count}} more",
          tight: "Hello{{name}}!",
          nested: "Result: {{value}}",
        },
      },
    },
  });
  return instance;
}

test("cjkSpacingPlugin spaces only CJK/Latin-or-digit-or-path boundaries in zh-Hans-CN and ja", () => {
  const i18n = createTestI18n();

  for (const [names, expected] of [
    ["本地、自定义", "查看本地、自定义及另外 29 个"],
    ["Alpha、Beta", "查看 Alpha、Beta 及另外 29 个"],
    ["本地、Alpha", "查看本地、Alpha 及另外 29 个"],
    ["Alpha、本地", "查看 Alpha、本地及另外 29 个"],
  ]) {
    assert.equal(i18n.t("seeMore", { names, count: 29 }), expected);
  }
  assert.equal(i18n.t("deleteFile", { path: "/etc/hosts" }), "是否允许 Spirit 删除 /etc/hosts？");
  assert.equal(i18n.t("deleteFile", { path: "说明.md" }), "是否允许 Spirit 删除说明.md？");
  assert.equal(i18n.t("shell", { reason: "列出目录" }), "是否允许 Spirit 列出目录？");
  assert.equal(i18n.t("shell", { reason: "list files" }), "是否允许 Spirit list files？");
  assert.equal(i18n.t("defaultRule"), "默认 .spirit/AGENTS.md");
  assert.equal(i18n.t("quoted", { name: "Alpha" }), "删除“Alpha”？");
  assert.equal(i18n.t("quoted", { name: "本地" }), "删除“本地”？");

  assert.equal(
    i18n.t("seeMore", { lng: "ja", names: "ローカル、カスタム", count: 29 }),
    "ローカル、カスタムと他 29 件を表示",
  );
  assert.equal(
    i18n.t("seeMore", { lng: "ja", names: "Alpha、Beta", count: 29 }),
    "Alpha、Beta と他 29 件を表示",
  );
  assert.equal(i18n.t("connect", { lng: "ja", provider: "ローカル" }), "ローカルに接続");
  assert.equal(i18n.t("connect", { lng: "ja", provider: "Alpha" }), "Alpha に接続");
});

test("cjkSpacingPlugin preserves Korean particle attachments and Latin templates", () => {
  const i18n = createTestI18n();

  assert.equal(
    i18n.t("seeMore", { lng: "ko", names: "로컬, 사용자 지정", count: 29 }),
    "로컬, 사용자 지정 외 29개 보기",
  );
  assert.equal(i18n.t("particle", { lng: "ko" }), "시스템 트레이에 Spirit을 표시합니다.");
  assert.equal(
    i18n.t("branch", { lng: "ko", branch: "main" }),
    "브랜치 main에 열린 끌어오기 요청이 없습니다.",
  );
  assert.equal(
    i18n.t("seeMore", { lng: "en-US", names: "Local, Custom", count: 29 }),
    "See Local, Custom and 29 more",
  );
});

test("cjkSpacingPlugin keeps missing placeholders and literal brace values verbatim", () => {
  const i18n = createTestI18n();

  assert.equal(i18n.t("connect"), "连接{{provider}}");
  assert.equal(i18n.t("nested", { value: "{{product.name}}/$&" }), "结果：{{product.name}}/$&");

  installCjkInterpolationSpacing(i18n);
  assert.equal(i18n.t("connect", { provider: "Alpha" }), "连接 Alpha");

  // Non-CJK templates short-circuit cleanly while still spacing CJK dynamic values (BMP, halfwidth
  // Katakana, and astral Han) when directly adjacent to Latin characters.
  assert.equal(
    i18n.t("nested", { lng: "en-US", value: "{{product.name}}/$&" }),
    "Result: {{product.name}}/$&",
  );
  assert.equal(i18n.t("tight", { lng: "en-US", name: "World" }), "HelloWorld!");
  assert.equal(i18n.t("tight", { lng: "en-US", name: "本地" }), "Hello 本地!");
  assert.equal(i18n.t("tight", { lng: "en-US", name: "ｶﾀｶﾅ" }), "Hello ｶﾀｶﾅ!");
  assert.equal(i18n.t("tight", { lng: "en-US", name: "\u{20000}" }), "Hello \u{20000}!");
});
