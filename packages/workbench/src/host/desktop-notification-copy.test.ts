import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, test } from "vitest";

import type { ToolApprovalPrompt, ToolApprovalRequest } from "@spiritagent/agent-core";
import { product } from "@spiritagent/product";
import i18n from "@spiritagent/sessions/lib/i18n-host";

import {
  approvalNotificationBody,
  type ApprovalNotificationInput,
} from "./desktop-notification-copy.js";

const workspaceRoot = path.resolve("/work/project");
const initialLanguage = i18n.language;

afterEach(async () => {
  await i18n.changeLanguage(initialLanguage);
});

function shell(reason?: string): ToolApprovalRequest {
  return { kind: "shell", command: "pnpm test", terminal: "zsh", ...(reason ? { reason } : {}) };
}

function body(
  request: ToolApprovalRequest,
  extra: Partial<ApprovalNotificationInput> = {},
): string {
  return approvalNotificationBody({
    prompt: { kind: "tool", request },
    toolName: "tool",
    workspaceRoot,
    ...extra,
  });
}

const P = product.name;

test("every approval asks whether the product may act, with CJK-aware spacing", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  assert.equal(body(shell("运行单元测试")), `是否允许 ${P} 运行单元测试？`);
  // Two adjacent Latin runs (product name, reason) stay apart.
  assert.equal(body(shell("Run the unit tests")), `是否允许 ${P} Run the unit tests？`);
  assert.equal(body(shell()), `是否允许 ${P} 运行 pnpm test？`);
  assert.equal(
    body({ kind: "web_fetch", url: "https://example.com" }),
    `是否允许 ${P} 获取 https://example.com？`,
  );
  assert.equal(
    body({ kind: "create_plan", planName: "迁移方案", contentChars: 1 }),
    `是否允许 ${P} 创建计划迁移方案？`,
  );
  assert.equal(
    body({ kind: "mcp_access", server: "browser", subject: "https://example.com" }),
    `是否允许 ${P} 使用 https://example.com？`,
  );

  await i18n.changeLanguage("ja");
  assert.equal(body(shell("単体テストを実行")), `${P} に「単体テストを実行」を許可しますか？`);
  assert.equal(
    body({ kind: "create_file", path: "README.md", contentChars: 1 }),
    `${P} に README.md の作成を許可しますか？`,
  );

  await i18n.changeLanguage("ko");
  assert.equal(
    body({ kind: "create_file", path: "README.md", contentChars: 1 }),
    `${P} 앱의 README.md 생성을 허용하시겠습니까?`,
  );
});

test("shell reasons embed as the verb phrase of a grammatical question", async () => {
  await i18n.changeLanguage("en-US");
  assert.equal(body(shell("Install dependencies")), `Allow ${P} to install dependencies?`);
  // Acronyms and brand casing survive; only a plain capitalized first word is lowercased.
  assert.equal(body(shell("API smoke test")), `Allow ${P} to API smoke test?`);
  assert.equal(body(shell("GitHub sync")), `Allow ${P} to GitHub sync?`);
  assert.equal(body(shell()), `Allow ${P} to run pnpm test?`);

  // German nouns stay capitalized.
  await i18n.changeLanguage("de");
  assert.equal(
    body(shell("Verzeichnisinhalte auflisten")),
    `Darf ${P} Verzeichnisinhalte auflisten?`,
  );

  await i18n.changeLanguage("fr");
  assert.equal(
    body(shell("Lister le contenu du dossier")),
    `Autoriser ${P} à lister le contenu du dossier ?`,
  );

  await i18n.changeLanguage("ru");
  assert.equal(
    body(shell("Показать содержимое каталога")),
    `Разрешить ${P} показать содержимое каталога?`,
  );
});

test("created files read by where they land relative to the workspace", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  const create = (filePath: string): ToolApprovalRequest => ({
    kind: "create_file",
    path: filePath,
    contentChars: 1,
  });
  assert.equal(body(create("README.md")), `是否允许 ${P} 创建 README.md？`);
  assert.equal(body(create("说明.md")), `是否允许 ${P} 创建说明.md？`);
  assert.equal(
    body(create("apps/desktop/main.ts")),
    `是否允许 ${P} 在 apps/desktop 下创建 main.ts？`,
  );
  assert.equal(body(create("文档/指南.md")), `是否允许 ${P} 在文档下创建指南.md？`);
  // An absolute path inside the workspace still reads relative to it.
  assert.equal(
    body(create(path.join(workspaceRoot, "apps", "desktop", "main.ts"))),
    `是否允许 ${P} 在 apps/desktop 下创建 main.ts？`,
  );
  const outside = path.resolve("/tmp/notes/todo.md");
  assert.equal(body(create(outside)), `是否允许 ${P} 在 ${path.dirname(outside)} 下创建 todo.md？`);
  // apply_patch file creation uses the same wording.
  assert.equal(
    body({ kind: "apply_patch", operation: "create_file", path: "src/new.ts" }),
    `是否允许 ${P} 在 src 下创建 new.ts？`,
  );

  await i18n.changeLanguage("en-US");
  assert.equal(
    body(create("apps/desktop/main.ts")),
    `Allow ${P} to create main.ts in apps/desktop?`,
  );
});

test("edited and deleted files name the workspace-relative path", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  assert.equal(
    body({ kind: "edit_file", path: "apps/desktop/main.ts", oldChars: 1, newChars: 2 }),
    `是否允许 ${P} 编辑 apps/desktop/main.ts？`,
  );
  assert.equal(
    body({ kind: "apply_patch", operation: "update_file", path: "README.md" }),
    `是否允许 ${P} 编辑 README.md？`,
  );
  assert.equal(
    body({ kind: "delete_file", path: "./old/日志.txt" }),
    `是否允许 ${P} 删除 old/日志.txt？`,
  );
  const outside = path.resolve("/etc/hosts");
  assert.equal(
    body({ kind: "apply_patch", operation: "delete_file", path: outside }),
    `是否允许 ${P} 删除 ${outside}？`,
  );
});

test("MCP calls prefer the spec titles on the request and fall back to readable ids", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  const request: ToolApprovalRequest = {
    kind: "lazy_tool_call",
    provider: "mcp",
    server: "issue-tracker",
    tool: "create_issue",
  };
  assert.equal(
    body({ ...request, serverTitle: "Issue Tracker Cloud", toolTitle: "新建问题" }),
    `是否允许 ${P} 调用 Issue Tracker Cloud 的新建问题？`,
  );
  assert.equal(body(request), `是否允许 ${P} 调用 Issue Tracker 的 Create Issue？`);

  await i18n.changeLanguage("en-US");
  assert.equal(body(request), `Allow ${P} to call Create Issue from Issue Tracker?`);
});

test("hook asks reuse the structured request, else surface the hook message", async () => {
  await i18n.changeLanguage("en-US");
  const withRequest: ToolApprovalPrompt = {
    kind: "hook",
    message: "Policy check",
    request: { kind: "delete_file", path: "build.log" },
  };
  assert.equal(
    approvalNotificationBody({ prompt: withRequest, toolName: "delete_file", workspaceRoot }),
    `Allow ${P} to delete build.log?`,
  );
  assert.equal(
    approvalNotificationBody({
      prompt: { kind: "hook", message: "  Requires a second reviewer  " },
      toolName: "deploy",
      workspaceRoot,
    }),
    "Requires a second reviewer",
  );
  assert.equal(
    approvalNotificationBody({
      prompt: { kind: "hook", message: undefined },
      toolName: "deploy_preview",
      workspaceRoot,
    }),
    `Allow ${P} to call Deploy Preview?`,
  );
});
