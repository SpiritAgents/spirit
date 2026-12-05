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
          connect: "Connect {{provider}}",
        },
      },
    },
  });
  return instance;
}

test("cjkSpacingPlugin spaces only CJK/Latin-or-digit-or-path boundaries in zh-Hans-CN and ja", () => {
  const i18n = createTestI18n();

  assert.equal(
    i18n.t("seeMore", { names: "小米、智谱 AI、自定义", count: 29 }),
    "查看小米、智谱 AI、自定义及另外 29 个",
  );
  assert.equal(
    i18n.t("seeMore", { names: "OpenAI、Anthropic", count: 29 }),
    "查看 OpenAI、Anthropic 及另外 29 个",
  );
  assert.equal(
    i18n.t("seeMore", { names: "小米、智谱 AI", count: 29 }),
    "查看小米、智谱 AI 及另外 29 个",
  );
  assert.equal(
    i18n.t("seeMore", { names: "OpenAI、小米", count: 29 }),
    "查看 OpenAI、小米及另外 29 个",
  );
  assert.equal(i18n.t("connect", { provider: "阿里云" }), "连接阿里云");
  assert.equal(i18n.t("connect", { provider: "OpenAI" }), "连接 OpenAI");
  assert.equal(i18n.t("deleteFile", { path: "/etc/hosts" }), "是否允许 Spirit 删除 /etc/hosts？");
  assert.equal(i18n.t("deleteFile", { path: "说明.md" }), "是否允许 Spirit 删除说明.md？");
  assert.equal(i18n.t("shell", { reason: "列出目录" }), "是否允许 Spirit 列出目录？");
  assert.equal(i18n.t("shell", { reason: "list files" }), "是否允许 Spirit list files？");
  assert.equal(i18n.t("defaultRule"), "默认 .spirit/AGENTS.md");
  assert.equal(i18n.t("quoted", { name: "OpenAI" }), "删除“OpenAI”？");
  assert.equal(i18n.t("quoted", { name: "小米" }), "删除“小米”？");

  assert.equal(
    i18n.t("seeMore", { lng: "ja", names: "小米、智譜 AI、カスタム", count: 29 }),
    "小米、智譜 AI、カスタムと他 29 件を表示",
  );
  assert.equal(
    i18n.t("seeMore", { lng: "ja", names: "OpenAI、Anthropic", count: 29 }),
    "OpenAI、Anthropic と他 29 件を表示",
  );
  assert.equal(i18n.t("connect", { lng: "ja", provider: "アリババ" }), "アリババに接続");
  assert.equal(i18n.t("connect", { lng: "ja", provider: "OpenAI" }), "OpenAI に接続");
});

test("cjkSpacingPlugin preserves Korean particle attachments and Latin templates", () => {
  const i18n = createTestI18n();

  assert.equal(
    i18n.t("seeMore", { lng: "ko", names: "샤오미, 지푸 AI, 사용자 지정", count: 29 }),
    "샤오미, 지푸 AI, 사용자 지정 외 29개 보기",
  );
  assert.equal(i18n.t("particle", { lng: "ko" }), "시스템 트레이에 Spirit을 표시합니다.");
  assert.equal(
    i18n.t("branch", { lng: "ko", branch: "main" }),
    "브랜치 main에 열린 끌어오기 요청이 없습니다.",
  );
  assert.equal(
    i18n.t("seeMore", { lng: "en-US", names: "Xiaomi, Zhipu AI, Custom", count: 29 }),
    "See Xiaomi, Zhipu AI, Custom and 29 more",
  );
});

test("cjkSpacingPlugin keeps missing placeholders and literal brace values verbatim", () => {
  const i18n = createTestI18n();

  assert.equal(i18n.t("connect"), "连接{{provider}}");
  assert.equal(i18n.t("nested", { value: "{{product.name}}/$&" }), "结果：{{product.name}}/$&");

  // Re-installing on the same instance is idempotent.
  installCjkInterpolationSpacing(i18n);
  assert.equal(i18n.t("connect", { provider: "OpenAI" }), "连接 OpenAI");
});
