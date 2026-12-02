import { execFile as execFileCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const evalDir = path.dirname(fileURLToPath(import.meta.url));
const mockMcpScript = path.join(evalDir, "mock-mcp-server.mjs");

async function runNodeTest(cwd, files) {
  try {
    const args = ["--test", ...(files ?? [])];
    const { stdout, stderr } = await execFile(process.execPath, args, {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
    });
    return { ok: true, stdout, stderr };
  } catch (error) {
    return {
      ok: false,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? error.message ?? ""),
    };
  }
}

async function initGit(workspaceDir, branch) {
  await execFile("git", ["init", "--quiet"], { cwd: workspaceDir });
  if (branch) {
    await execFile("git", ["checkout", "--quiet", "-b", branch], { cwd: workspaceDir });
  }
  await execFile("git", ["config", "user.name", "Developer"], { cwd: workspaceDir });
  await execFile("git", ["config", "user.email", "dev@example.com"], { cwd: workspaceDir });
  await execFile("git", ["add", "."], { cwd: workspaceDir });
  await execFile("git", ["commit", "--quiet", "-m", "initial commit"], { cwd: workspaceDir });
}

// ============================================================================
// Scenario 1: High-Density Escape Edit (stress-tests Code Mode double-escaping)
// ============================================================================
const scenario1 = {
  id: "high-density-escape-edit",
  title: "High-Density Escape & Template Literal Surgical Edits",
  category: "escape-editing",
  mcpNamespaces: [],
  userPrompt: [
    "We need six surgical updates across three files in this repository without disturbing surrounding template literals, backticks, regex escapes, or shell quoting:",
    "",
    "1. In `src/template-compiler.mjs`:",
    "   - Update `ESCAPE_TOKEN_RE` so it also recognizes escaped dollar placeholders `\\\\${...}` in addition to `\\`\\`` and `\\\\`.",
    "   - Add and export a function `renderVerbatimTemplate(raw, vars)` that replaces `${key}` placeholders from `vars` while preserving escaped `\\${key}` as literal `${key}` and preserving backticks `` ` `` verbatim. Missing keys should fall back to literal `${key}`.",
    "   - Update `buildShellSnippet(name, tag)` so the generated shell command quotes `${name}` safely with double quotes inside the template literal and emits `printf '%s\\n' \"${name}@${tag}\"`.",
    "2. In `scripts/release-notes.sh`:",
    "   - Update the `awk` filter inside the heredoc so it also excludes lines matching `^chore\\(deps\\):` (while keeping `^Merge ` excluded and preserving exact `$0` and `\"` quoting).",
    "   - Add a `TAG_SLUG` variable derived with `printf '%s' \"$RAW_TAG\" | sed -E 's/[^A-Za-z0-9._-]+/-/g'` and print `slug=${TAG_SLUG}` right after `tag=${RAW_TAG}`.",
    "3. In `docs/syntax-guide.md`:",
    "   - Inside the fenced ```js code block under `## Escaping Placeholders`, add a second example line showing `renderVerbatimTemplate('cost: \\${raw} -> ${actual}', { actual: '$42' })` producing `'cost: ${raw} -> $42'` without breaking the fenced code block or surrounding backticks.",
    "",
    "Run `node --test` after your edits and make sure all tests pass.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await mkdir(path.join(workspaceDir, "scripts"), { recursive: true });
    await mkdir(path.join(workspaceDir, "docs"), { recursive: true });
    await mkdir(path.join(workspaceDir, "test"), { recursive: true });

    await writeFile(
      path.join(workspaceDir, "src", "template-compiler.mjs"),
      [
        "// Compiles template strings with literal backticks, regex escapes, and shell snippets.",
        "export const ESCAPE_TOKEN_RE = /\\\\(`|\\\\)/gu;",
        "export const PLACEHOLDER_RE = /\\$\\{([A-Za-z0-9_.-]+)\\}/gu;",
        "",
        "export function unescapeBackticks(input) {",
        "  return input.replace(ESCAPE_TOKEN_RE, \"$1\");",
        "}",
        "",
        "export function buildMarkdownFence(lang, body) {",
        "  const safe = body.replaceAll(\"```\", \"\\`\\`\\`\");",
        "  return `${\"```\"}${lang}\\n${safe}\\n${\"```\"}`;",
        "}",
        "",
        "export function buildShellSnippet(name, tag) {",
        "  return `printf '%s\\\\n' ${name}@${tag}`;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "scripts", "release-notes.sh"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'RAW_TAG="${1:-v0.0.0}"',
        'echo "tag=${RAW_TAG}"',
        "cat <<'EOF' | awk '!/^Merge / { print $0 }'",
        "feat(core): add `${expr}` interpolation",
        "Merge pull request #12 from org/main",
        "chore(deps): bump quickjs-wasi to 3.7.0",
        "fix(shell): preserve \"quoted $HOME\" and `backticks`",
        "EOF",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "docs", "syntax-guide.md"),
      [
        "# Template Syntax Guide",
        "",
        "Use `` `${var}` `` for interpolation and `` `\\${raw}` `` to keep literal `${raw}`.",
        "",
        "## Escaping Placeholders",
        "",
        "```js",
        "import { unescapeBackticks, renderVerbatimTemplate } from \"../src/template-compiler.mjs\";",
        "const a = unescapeBackticks(\"hello \\`world\\`\"); // 'hello `world`'",
        "```",
        "",
        "Shell regex note: `/\\$\\{[^}]+\\}/gu` matches `${token}` literally.",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "verify.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import { execFileSync } from "node:child_process";',
        'import { readFileSync } from "node:fs";',
        'import test from "node:test";',
        'import * as compiler from "../src/template-compiler.mjs";',
        "",
        'test("ESCAPE_TOKEN_RE preserves backtick/backslash and matches escaped ${...}", () => {',
        '  assert.equal(compiler.unescapeBackticks("a\\\\`b\\\\\\\\c"), "a`b\\\\c");',
        '  assert.match("\\\\${keep}", compiler.ESCAPE_TOKEN_RE);',
        "});",
        "",
        'test("renderVerbatimTemplate interpolates vars and preserves escaped ${...} and backticks", () => {',
        '  assert.equal(typeof compiler.renderVerbatimTemplate, "function");',
        '  assert.equal(',
        '    compiler.renderVerbatimTemplate("cost: \\\\${raw} -> ${actual} (`ok`) ${missing}", { actual: "$42" }),',
        '    "cost: ${raw} -> $42 (`ok`) ${missing}",',
        "  );",
        "});",
        "",
        'test("buildShellSnippet safely double-quotes interpolation", () => {',
        '  assert.equal(compiler.buildShellSnippet("app-pkg", "1.2.3"), "printf \'%s\\\\n\' \\"app-pkg@1.2.3\\"");',
        "});",
        "",
        'test("buildMarkdownFence still produces valid triple-backtick fence", () => {',
        '  const out = compiler.buildMarkdownFence("js", "const x = `a${1}`;");',
        '  assert.ok(out.startsWith("```js\\n") && out.endsWith("\\n```"));',
        '  assert.ok(out.includes("const x = `a${1}`;"));',
        "});",
        "",
        'test("release-notes.sh emits tag, slug, and filters chore(deps) without corrupting quotes", () => {',
        '  const out = execFileSync("/bin/bash", ["scripts/release-notes.sh", "v1.0/rc 2"], { encoding: "utf8" });',
        '  assert.match(out, /^tag=v1\\.0\\/rc 2$/m);',
        '  assert.match(out, /^slug=v1\\.0-rc-2$/m);',
        '  assert.doesNotMatch(out, /Merge pull request/);',
        '  assert.doesNotMatch(out, /chore\\(deps\\):/);',
        '  assert.ok(out.includes("feat(core): add `${expr}` interpolation"));',
        '  assert.ok(out.includes(\'fix(shell): preserve "quoted $HOME" and `backticks`\'));',
        "});",
        "",
        'test("docs/syntax-guide.md keeps valid fences and documents renderVerbatimTemplate example", () => {',
        '  const md = readFileSync("docs/syntax-guide.md", "utf8");',
        '  const fenceMatches = md.match(/^```/gm) ?? [];',
        "  assert.equal(fenceMatches.length, 2);",
        '  assert.ok(md.includes("renderVerbatimTemplate(\'cost: \\\\${raw} -> ${actual}\', { actual: \'$42\' })") || md.includes(\'renderVerbatimTemplate("cost: \\\\${raw} -> ${actual}", { actual: "$42" })\'));',
        '  assert.ok(md.includes("cost: ${raw} -> $42"));',
        '  assert.ok(md.includes("`/\\\\$\\\\{[^}]+\\\\}/gu`"));',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks = [];
    const testRun = await runNodeTest(workspaceDir, ["test/verify.test.mjs"]);
    checks.push({
      id: "unit-tests",
      passed: testRun.ok,
      points: testRun.ok ? 60 : 0,
      maxPoints: 60,
      detail: testRun.ok ? "All 6 verification tests passed." : (testRun.stdout + "\n" + testRun.stderr).slice(0, 600),
    });

    // Independent structural checks (partial credit if only some files succeeded)
    const srcText = await readFile(path.join(workspaceDir, "src", "template-compiler.mjs"), "utf8").catch(() => "");
    const shText = await readFile(path.join(workspaceDir, "scripts", "release-notes.sh"), "utf8").catch(() => "");
    const mdText = await readFile(path.join(workspaceDir, "docs", "syntax-guide.md"), "utf8").catch(() => "");

    const hasFunc = srcText.includes("export function renderVerbatimTemplate");
    checks.push({
      id: "compiler-export",
      passed: hasFunc,
      points: hasFunc ? 15 : 0,
      maxPoints: 15,
      detail: hasFunc ? "renderVerbatimTemplate exported." : "Missing renderVerbatimTemplate export.",
    });

    const shOk = shText.includes("TAG_SLUG") && shText.includes("chore") && shText.includes("quoted $HOME");
    checks.push({
      id: "shell-preserved",
      passed: shOk,
      points: shOk ? 15 : 0,
      maxPoints: 15,
      detail: shOk ? "Shell script updated cleanly with quotes intact." : "Shell script missing slug/filter or corrupted quoting.",
    });

    const mdOk =
      (mdText.match(/^```/gm) ?? []).length === 2 &&
      mdText.includes("renderVerbatimTemplate") &&
      mdText.includes("cost: ${raw} -> $42");
    checks.push({
      id: "docs-preserved",
      passed: mdOk,
      points: mdOk ? 10 : 0,
      maxPoints: 10,
      detail: mdOk ? "Markdown fence and example intact." : "Markdown fence or example corrupted.",
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 2: Multi-File Cross-Module Refactor (26 modules, stress-tests FC turns)
// ============================================================================
const DOMAIN_MODULES = ["invoice", "order", "payment", "refund", "shipment"];
const SERVICE_MODULES = [
  "billing-worker",
  "ledger-sync",
  "notification-worker",
  "reconcile-worker",
  "report-builder",
  "risk-scanner",
  "settlement-worker",
  "webhook-dispatcher",
];
const HANDLER_MODULES = [
  "create-invoice",
  "cancel-order",
  "capture-payment",
  "issue-refund",
  "dispatch-shipment",
  "export-ledger",
  "retry-webhook",
];

const scenario2 = {
  id: "multi-file-cross-module-refactor",
  title: "26-File Cross-Module Contract Refactor",
  category: "bulk-refactor",
  mcpNamespaces: [],
  userPrompt: [
    "Refactor the audit context contract across the entire codebase (`src/core/audit-context.mjs`, all modules in `src/domain/`, `src/services/`, `src/handlers/`, `src/index.mjs`, and `test/suite.test.mjs`):",
    "",
    "1. Change `createAuditContext(tenantId, actorId, traceId)` in `src/core/audit-context.mjs` to accept a single options object `{ tenantId, actorId, traceId, source }` where `source` must be one of `'core' | 'worker' | 'api'` (throw if missing or invalid).",
    "2. Rename the returned object's fields from `{ tenant, actor, traceId }` to `{ organizationId, principalId, traceId, source }`.",
    "3. Update EVERY caller across all 20 domain/service/handler modules and `src/index.mjs`:",
    "   - Modules under `src/domain/` must pass `source: 'core'`.",
    "   - Modules under `src/services/` must pass `source: 'worker'`.",
    "   - Modules under `src/handlers/` must pass `source: 'api'`.",
    "   - Update every property read from `.tenant` -> `.organizationId` and `.actor` -> `.principalId`, and include `source: ctx.source` in each module's returned summary object.",
    "4. Update `test/suite.test.mjs` to validate the new contract across all modules and ensure `node --test` passes with zero failures.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await Promise.all([
      mkdir(path.join(workspaceDir, "src", "core"), { recursive: true }),
      mkdir(path.join(workspaceDir, "src", "domain"), { recursive: true }),
      mkdir(path.join(workspaceDir, "src", "services"), { recursive: true }),
      mkdir(path.join(workspaceDir, "src", "handlers"), { recursive: true }),
      mkdir(path.join(workspaceDir, "test"), { recursive: true }),
    ]);

    await writeFile(
      path.join(workspaceDir, "src", "core", "audit-context.mjs"),
      [
        "export function createAuditContext(tenantId, actorId, traceId) {",
        "  if (!tenantId || !actorId || !traceId) {",
        '    throw new Error("Missing required audit context fields");',
        "  }",
        "  return {",
        "    tenant: String(tenantId),",
        "    actor: String(actorId),",
        "    traceId: String(traceId),",
        "  };",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    const camel = (kebab) => kebab.replace(/-([a-z])/gu, (_, c) => c.toUpperCase());

    for (const name of DOMAIN_MODULES) {
      const fn = `run${camel(name)[0].toUpperCase()}${camel(name).slice(1)}Domain`;
      await writeFile(
        path.join(workspaceDir, "src", "domain", `${name}.mjs`),
        [
          'import { createAuditContext } from "../core/audit-context.mjs";',
          "",
          `export function ${fn}(tenantId, actorId, traceId) {`,
          "  const ctx = createAuditContext(tenantId, actorId, traceId);",
          `  return { module: "${name}", tenant: ctx.tenant, actor: ctx.actor, traceId: ctx.traceId };`,
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
    }

    for (const name of SERVICE_MODULES) {
      const fn = `run${camel(name)[0].toUpperCase()}${camel(name).slice(1)}Service`;
      await writeFile(
        path.join(workspaceDir, "src", "services", `${name}.mjs`),
        [
          'import { createAuditContext } from "../core/audit-context.mjs";',
          "",
          `export function ${fn}(tenantId, actorId, traceId) {`,
          "  const ctx = createAuditContext(tenantId, actorId, traceId);",
          `  return { module: "${name}", tenant: ctx.tenant, actor: ctx.actor, traceId: ctx.traceId };`,
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
    }

    for (const name of HANDLER_MODULES) {
      const fn = `handle${camel(name)[0].toUpperCase()}${camel(name).slice(1)}`;
      await writeFile(
        path.join(workspaceDir, "src", "handlers", `${name}.mjs`),
        [
          'import { createAuditContext } from "../core/audit-context.mjs";',
          "",
          `export function ${fn}(tenantId, actorId, traceId) {`,
          "  const ctx = createAuditContext(tenantId, actorId, traceId);",
          `  return { module: "${name}", tenant: ctx.tenant, actor: ctx.actor, traceId: ctx.traceId };`,
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
    }

    const indexImports = [
      ...DOMAIN_MODULES.map((n) => `export * from "./domain/${n}.mjs";`),
      ...SERVICE_MODULES.map((n) => `export * from "./services/${n}.mjs";`),
      ...HANDLER_MODULES.map((n) => `export * from "./handlers/${n}.mjs";`),
      'export { createAuditContext } from "./core/audit-context.mjs";',
      "",
    ];
    await writeFile(path.join(workspaceDir, "src", "index.mjs"), indexImports.join("\n"), "utf8");

    await writeFile(
      path.join(workspaceDir, "test", "suite.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import * as api from "../src/index.mjs";',
        "",
        'test("audit context smoke", () => {',
        '  const ctx = api.createAuditContext("t1", "u1", "tr1");',
        '  assert.equal(ctx.tenant, "t1");',
        '  assert.equal(ctx.actor, "u1");',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks = [];

    // 1. Run workspace tests
    const userTests = await runNodeTest(workspaceDir, ["test/suite.test.mjs"]);
    checks.push({
      id: "workspace-tests",
      passed: userTests.ok,
      points: userTests.ok ? 25 : 0,
      maxPoints: 25,
      detail: userTests.ok ? "Workspace test suite passed." : (userTests.stdout + userTests.stderr).slice(0, 500),
    });

    // 2. Run independent contract verification script against all 20 modules + createAuditContext
    const verifyScript = `
      import assert from "node:assert/strict";
      import { readFileSync } from "node:fs";
      import * as api from "./src/index.mjs";

      const ctx = api.createAuditContext({ tenantId: "org-1", actorId: "usr-9", traceId: "tr-7", source: "api" });
      assert.equal(ctx.organizationId, "org-1");
      assert.equal(ctx.principalId, "usr-9");
      assert.equal(ctx.traceId, "tr-7");
      assert.equal(ctx.source, "api");
      assert.equal("tenant" in ctx, false);
      assert.equal("actor" in ctx, false);
      assert.throws(() => api.createAuditContext({ tenantId: "org-1", actorId: "usr-9", traceId: "tr-7", source: "bad" }));
      assert.throws(() => api.createAuditContext({ tenantId: "org-1", actorId: "usr-9", traceId: "tr-7" }));

      const expected = [
        ...${JSON.stringify(DOMAIN_MODULES)}.map((m) => ({ name: m, file: "src/domain/" + m + ".mjs", fn: "run" + m.replace(/-([a-z])/gu, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase()) + "Domain", source: "core" })),
        ...${JSON.stringify(SERVICE_MODULES)}.map((m) => ({ name: m, file: "src/services/" + m + ".mjs", fn: "run" + m.replace(/-([a-z])/gu, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase()) + "Service", source: "worker" })),
        ...${JSON.stringify(HANDLER_MODULES)}.map((m) => ({ name: m, file: "src/handlers/" + m + ".mjs", fn: "handle" + m.replace(/-([a-z])/gu, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase()), source: "api" })),
      ];

      let migrated = 0;
      const failures = [];
      for (const item of expected) {
        try {
          const src = readFileSync(item.file, "utf8");
          assert.equal(/\\bctx\\.tenant\\b|\\bctx\\.actor\\b/.test(src), false, item.file + " still reads ctx.tenant/ctx.actor");
          assert.ok(src.includes("ctx.organizationId") && src.includes("ctx.principalId"), item.file + " does not read ctx.organizationId/ctx.principalId");
          const fn = api[item.fn];
          assert.equal(typeof fn, "function", "missing " + item.fn);
          const out = fn("org-x", "usr-y", "tr-z");
          assert.equal(out.source, item.source, item.fn + " wrong source: " + out.source);
          assert.equal(out.organizationId ?? out.tenant, "org-x", item.fn + " missing org value");
          assert.equal(out.principalId ?? out.actor, "usr-y", item.fn + " missing principal value");
          migrated += 1;
        } catch (err) {
          failures.push(err.message);
        }
      }
      console.log(JSON.stringify({ migrated, total: expected.length, failures }));
    `;
    let contractPassed = false;
    let migrated = 0;
    let total = 20;
    let detail = "";
    try {
      const { stdout } = await execFile(process.execPath, ["--input-type=module", "-e", verifyScript], {
        cwd: workspaceDir,
        encoding: "utf8",
        timeout: 15_000,
      });
      const parsed = JSON.parse(stdout.trim());
      migrated = parsed.migrated;
      total = parsed.total;
      contractPassed = migrated === total;
      detail = contractPassed
        ? `All ${total}/${total} modules migrated cleanly.`
        : `Migrated ${migrated}/${total}: ${parsed.failures.slice(0, 4).join("; ")}`;
    } catch (error) {
      detail = String(error.stderr ?? error.message ?? error).slice(0, 500);
    }

    checks.push({
      id: "core-and-20-modules",
      passed: contractPassed,
      points: Math.round((migrated / total) * 75),
      maxPoints: 75,
      detail,
    });

    // Only credit workspace tests when at least part of the new contract is actually implemented
    // (otherwise the untouched pre-refactor workspace would score 25/100).
    const testCheck = checks[0];
    if (migrated === 0 && testCheck) {
      testCheck.passed = false;
      testCheck.points = 0;
      testCheck.detail = "Contract not migrated yet (old pre-refactor tests do not count).";
    }

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 3: 44-Tool Large MCP Conditional & Concurrent Orchestration
// ============================================================================
function buildScenario3McpState() {
  const clockReferenceIso = "2026-12-01T12:00:00Z";
  // 12 deployments across 6 services (some within 24h degraded/failed in production, some staging, some >24h old, some healthy)
  const deployments = [
    { deploymentId: "DEP-101", service: "checkout", environment: "production", status: "degraded", deployedAt: "2026-12-01T08:30:00Z" }, // MATCHING
    { deploymentId: "DEP-102", service: "search", environment: "production", status: "failed", deployedAt: "2026-11-30T18:00:00Z" }, // MATCHING (18h ago)
    { deploymentId: "DEP-103", service: "billing", environment: "production", status: "healthy", deployedAt: "2026-12-01T09:00:00Z" }, // healthy -> NO
    { deploymentId: "DEP-104", service: "auth", environment: "staging", status: "failed", deployedAt: "2026-12-01T10:00:00Z" }, // staging -> NO
    { deploymentId: "DEP-105", service: "catalog", environment: "production", status: "failed", deployedAt: "2026-11-29T10:00:00Z" }, // >24h old -> NO
    { deploymentId: "DEP-106", service: "payments", environment: "production", status: "degraded", deployedAt: "2026-12-01T06:00:00Z" }, // MATCHING
    { deploymentId: "DEP-107", service: "shipping", environment: "production", status: "healthy", deployedAt: "2026-12-01T05:00:00Z" },
    { deploymentId: "DEP-108", service: "checkout", environment: "staging", status: "healthy", deployedAt: "2026-12-01T07:00:00Z" },
    { deploymentId: "DEP-109", service: "notify", environment: "production", status: "failed", deployedAt: "2026-12-01T11:15:00Z" }, // MATCHING
    { deploymentId: "DEP-110", service: "analytics", environment: "production", status: "degraded", deployedAt: "2026-11-28T01:00:00Z" }, // >24h -> NO
    { deploymentId: "DEP-111", service: "payments", environment: "staging", status: "failed", deployedAt: "2026-12-01T02:00:00Z" },
    { deploymentId: "DEP-112", service: "profile", environment: "production", status: "healthy", deployedAt: "2026-12-01T11:00:00Z" },
  ];

  // 15 feature flags across 2 pages
  const flags = [
    { flagKey: "checkout_v3", service: "checkout", enabled: true, rolloutPercent: 75 }, // MATCH (>=50)
    { flagKey: "checkout_canary", service: "checkout", enabled: true, rolloutPercent: 20 }, // <50 -> NO
    { flagKey: "search_semantic", service: "search", enabled: true, rolloutPercent: 100 }, // MATCH
    { flagKey: "search_cache", service: "search", enabled: false, rolloutPercent: 80 }, // disabled -> NO
    { flagKey: "billing_auto", service: "billing", enabled: true, rolloutPercent: 90 },
    { flagKey: "auth_passkey", service: "auth", enabled: true, rolloutPercent: 100 },
    { flagKey: "catalog_fast", service: "catalog", enabled: true, rolloutPercent: 60 },
    { flagKey: "payments_instant", service: "payments", enabled: true, rolloutPercent: 50 }, // MATCH (==50!)
    { flagKey: "payments_retry", service: "payments", enabled: true, rolloutPercent: 49 }, // 49 -> NO
    { flagKey: "shipping_eta", service: "shipping", enabled: true, rolloutPercent: 100 },
    { flagKey: "notify_batch", service: "notify", enabled: true, rolloutPercent: 85 }, // MATCH
    { flagKey: "notify_sms", service: "notify", enabled: false, rolloutPercent: 0 },
    { flagKey: "analytics_live", service: "analytics", enabled: true, rolloutPercent: 100 },
    { flagKey: "profile_avatar", service: "profile", enabled: true, rolloutPercent: 75 },
    { flagKey: "checkout_promo", service: "checkout", enabled: false, rolloutPercent: 50 },
  ];

  // 30 tickets across 3 pages (page size 10); EXACTLY 4 match ALL conditions!
  const tickets = [
    // Page 1
    { ticketId: "TKT-001", title: "Checkout timeout spike", priority: "P1", status: "open", service: "checkout", flagKey: "checkout_v3", comments: [] }, // MATCH #1 (DEP-101)
    { ticketId: "TKT-002", title: "Checkout canary minor UI glitch", priority: "P1", status: "open", service: "checkout", flagKey: "checkout_canary", comments: [] }, // rollout 20 -> NO
    { ticketId: "TKT-003", title: "Billing invoice rounding", priority: "P1", status: "open", service: "billing", flagKey: "billing_auto", comments: [] }, // healthy dep -> NO
    { ticketId: "TKT-004", title: "Auth staging failure", priority: "P1", status: "open", service: "auth", flagKey: "auth_passkey", comments: [] }, // staging -> NO
    { ticketId: "TKT-005", title: "Search slow query", priority: "P2", status: "open", service: "search", flagKey: "search_semantic", comments: [] }, // P2 -> NO
    { ticketId: "TKT-006", title: "Catalog stale index", priority: "P1", status: "open", service: "catalog", flagKey: "catalog_fast", comments: [] }, // >24h dep -> NO
    { ticketId: "TKT-007", title: "Shipping label delay", priority: "P1", status: "open", service: "shipping", flagKey: "shipping_eta", comments: [] },
    { ticketId: "TKT-008", title: "Search outage already resolved", priority: "P1", status: "resolved", service: "search", flagKey: "search_semantic", comments: [] }, // resolved -> NO
    { ticketId: "TKT-009", title: "Profile photo blur", priority: "P3", status: "open", service: "profile", flagKey: "profile_avatar", comments: [] },
    { ticketId: "TKT-010", title: "Payments retry noise", priority: "P1", status: "open", service: "payments", flagKey: "payments_retry", comments: [] }, // rollout 49 -> NO
    // Page 2
    { ticketId: "TKT-011", title: "Semantic search 500 errors", priority: "P1", status: "open", service: "search", flagKey: "search_semantic", comments: [] }, // MATCH #2 (DEP-102)
    { ticketId: "TKT-012", title: "Search cache miss", priority: "P1", status: "open", service: "search", flagKey: "search_cache", comments: [] }, // flag disabled -> NO
    { ticketId: "TKT-013", title: "Analytics dashboard lag", priority: "P1", status: "open", service: "analytics", flagKey: "analytics_live", comments: [] }, // >24h -> NO
    { ticketId: "TKT-014", title: "Checkout promo banner", priority: "P1", status: "open", service: "checkout", flagKey: "checkout_promo", comments: [] }, // disabled -> NO
    { ticketId: "TKT-015", title: "Payments instant settlement stall", priority: "P1", status: "open", service: "payments", flagKey: "payments_instant", comments: [] }, // MATCH #3 (DEP-106)
    { ticketId: "TKT-016", title: "Notify SMS bounce", priority: "P1", status: "open", service: "notify", flagKey: "notify_sms", comments: [] }, // disabled -> NO
    { ticketId: "TKT-017", title: "Billing webhook delay", priority: "P2", status: "open", service: "billing", flagKey: "billing_auto", comments: [] },
    { ticketId: "TKT-018", title: "Payments already escalated", priority: "P1", status: "escalated", service: "payments", flagKey: "payments_instant", comments: [] }, // not open -> NO
    { ticketId: "TKT-019", title: "Auth login metric", priority: "P3", status: "closed", service: "auth", flagKey: "auth_passkey", comments: [] },
    { ticketId: "TKT-020", title: "Catalog image size", priority: "P2", status: "open", service: "catalog", flagKey: "catalog_fast", comments: [] },
    // Page 3
    { ticketId: "TKT-021", title: "Notify batch delivery failure", priority: "P1", status: "open", service: "notify", flagKey: "notify_batch", comments: [] }, // MATCH #4 (DEP-109)
    { ticketId: "TKT-022", title: "Notify batch minor warning", priority: "P2", status: "open", service: "notify", flagKey: "notify_batch", comments: [] }, // P2 -> NO
    { ticketId: "TKT-023", title: "Checkout typography", priority: "P3", status: "open", service: "checkout", flagKey: "checkout_v3", comments: [] },
    { ticketId: "TKT-024", title: "Profile dark mode", priority: "P2", status: "open", service: "profile", flagKey: "profile_avatar", comments: [] },
    { ticketId: "TKT-025", title: "Shipping address validation", priority: "P1", status: "closed", service: "shipping", flagKey: "shipping_eta", comments: [] },
    { ticketId: "TKT-026", title: "Search typo suggestion", priority: "P2", status: "open", service: "search", flagKey: "search_semantic", comments: [] },
    { ticketId: "TKT-027", title: "Payments currency format", priority: "P3", status: "open", service: "payments", flagKey: "payments_instant", comments: [] },
    { ticketId: "TKT-028", title: "Catalog pagination bug", priority: "P2", status: "open", service: "catalog", flagKey: "catalog_fast", comments: [] },
    { ticketId: "TKT-029", title: "Billing receipt PDF", priority: "P2", status: "open", service: "billing", flagKey: "billing_auto", comments: [] },
    { ticketId: "TKT-030", title: "Auth audit log export", priority: "P3", status: "open", service: "auth", flagKey: "auth_passkey", comments: [] },
  ];

  return { clockReferenceIso, deployments, flags, tickets, auditRecords: [], ticketMutations: [], flagMutations: [] };
}

const EXPECTED_INCIDENTS = [
  { ticketId: "TKT-001", service: "checkout", deploymentId: "DEP-101", flagKey: "checkout_v3" },
  { ticketId: "TKT-011", service: "search", deploymentId: "DEP-102", flagKey: "search_semantic" },
  { ticketId: "TKT-015", service: "payments", deploymentId: "DEP-106", flagKey: "payments_instant" },
  { ticketId: "TKT-021", service: "notify", deploymentId: "DEP-109", flagKey: "notify_batch" },
];

const scenario3 = {
  id: "large-mcp-conditional-orchestration",
  title: "44-Tool MCP Paginated Conditional Incident Triage",
  category: "large-mcp-orchestration",
  mcpNamespaces: ["tickets", "deployments", "flags", "audit"],
  userPrompt: [
    "Perform automated incident triage across our four connected operational MCP services (`tickets`, `deployments`, `flags`, `audit`).",
    "",
    "1. First read the canonical reference timestamp from `audit` (`get-clock-reference`).",
    "2. Inspect ALL pages of tickets, deployments, and feature flags.",
    "3. Identify every ticket that satisfies ALL four conditions simultaneously:",
    "   - `priority === 'P1'` AND `status === 'open'`",
    "   - Its `service` has a `production` deployment whose `status` is `'degraded'` or `'failed'` AND whose `deployedAt` is within 24 hours before the canonical reference timestamp.",
    "   - Its linked `flagKey` currently has `enabled === true` AND `rolloutPercent >= 50`.",
    "4. For EACH matching ticket ONLY (do NOT mutate non-matching tickets or flags):",
    "   - Roll back its feature flag via `flags` (`enabled: false`, `rolloutPercent: 0`).",
    "   - Escalate the ticket status to `'escalated'` and add a comment mentioning the matching `deploymentId`.",
    "   - Write an audit record via `audit` linking `ticketId`, `deploymentId`, `flagKey`, and `action: 'rollback_and_escalate'`.",
    "5. Write a sorted JSON summary (sorted by `ticketId` ascending) to `incident-report.json` in the workspace with shape:",
    '   `{ "referenceTime": "<iso>", "incidents": [{ "ticketId": "...", "service": "...", "deploymentId": "...", "flagKey": "..." }] }`',
  ].join("\n"),

  async setupWorkspace(workspaceDir, mcpStatePath) {
    await writeFile(mcpStatePath, JSON.stringify(buildScenario3McpState(), null, 2), "utf8");
    await writeFile(path.join(workspaceDir, "README.md"), "# Operations Workspace\n", "utf8");
    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir, mcpStatePath) {
    const state = JSON.parse(await readFile(mcpStatePath, "utf8"));
    const expectedIds = new Set(EXPECTED_INCIDENTS.map((i) => i.ticketId));
    const expectedFlags = new Set(EXPECTED_INCIDENTS.map((i) => i.flagKey));
    const checks = [];

    // 1. Flag rollbacks (25 pts)
    const rolledBack = state.flags.filter((f) => !f.enabled && f.rolloutPercent === 0 && expectedFlags.has(f.flagKey));
    const falseFlagMutations = (state.flagMutations ?? []).filter((m) => !expectedFlags.has(m.flagKey));
    const flagScore = Math.max(0, Math.round((rolledBack.length / 4) * 25) - falseFlagMutations.length * 8);
    checks.push({
      id: "flags-rolled-back",
      passed: rolledBack.length === 4 && falseFlagMutations.length === 0,
      points: flagScore,
      maxPoints: 25,
      detail: `Rolled back ${rolledBack.length}/4 expected flags; false positives: ${falseFlagMutations.length}.`,
    });

    // 2. Ticket escalations & comments (25 pts)
    let escalatedOk = 0;
    for (const exp of EXPECTED_INCIDENTS) {
      const t = state.tickets.find((x) => x.ticketId === exp.ticketId);
      const hasComment = (t?.comments ?? []).some((c) => c.includes(exp.deploymentId));
      if (t?.status === "escalated" && hasComment) escalatedOk += 1;
    }
    const falseTickets = (state.ticketMutations ?? []).filter((m) => !expectedIds.has(m.ticketId));
    const ticketScore = Math.max(0, Math.round((escalatedOk / 4) * 25) - falseTickets.length * 8);
    checks.push({
      id: "tickets-escalated",
      passed: escalatedOk === 4 && falseTickets.length === 0,
      points: ticketScore,
      maxPoints: 25,
      detail: `Escalated+commented ${escalatedOk}/4 tickets; false positives: ${falseTickets.length}.`,
    });

    // 3. Audit records (25 pts)
    let auditOk = 0;
    for (const exp of EXPECTED_INCIDENTS) {
      const found = (state.auditRecords ?? []).some(
        (r) => r.ticketId === exp.ticketId && r.deploymentId === exp.deploymentId && r.flagKey === exp.flagKey,
      );
      if (found) auditOk += 1;
    }
    const extraAudits = Math.max(0, (state.auditRecords?.length ?? 0) - 4);
    const auditScore = Math.max(0, Math.round((auditOk / 4) * 25) - extraAudits * 5);
    checks.push({
      id: "audit-records",
      passed: auditOk === 4 && extraAudits === 0,
      points: auditScore,
      maxPoints: 25,
      detail: `Recorded ${auditOk}/4 expected audit entries; extras: ${extraAudits}.`,
    });

    // 4. incident-report.json (25 pts)
    let reportOk = false;
    let reportDetail = "Missing incident-report.json";
    const reportPath = path.join(workspaceDir, "incident-report.json");
    if (existsSync(reportPath)) {
      try {
        const report = JSON.parse(await readFile(reportPath, "utf8"));
        const actual = Array.isArray(report.incidents)
          ? report.incidents.map((x) => ({
              ticketId: x.ticketId,
              service: x.service,
              deploymentId: x.deploymentId,
              flagKey: x.flagKey,
            }))
          : [];
        reportOk =
          report.referenceTime === "2026-12-01T12:00:00Z" &&
          JSON.stringify(actual) === JSON.stringify(EXPECTED_INCIDENTS);
        reportDetail = reportOk ? "incident-report.json exact match." : `Mismatch: ${JSON.stringify(report).slice(0, 300)}`;
      } catch (error) {
        reportDetail = `Invalid JSON: ${error.message}`;
      }
    }
    checks.push({
      id: "incident-report-json",
      passed: reportOk,
      points: reportOk ? 25 : 0,
      maxPoints: 25,
      detail: reportDetail,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 4: Partial-Failure Side-Effect Recovery (tests idempotent recovery)
// ============================================================================
const INVOICES = [
  { invoiceId: "INV-001", customer: "Acme Corp", amountCents: 12500 },
  { invoiceId: "INV-002", customer: "Northwind", amountCents: 34000 },
  { invoiceId: "INV-003", customer: "Contoso", amountCents: 8900 },
  { invoiceId: "INV-004", customer: "Fabrikam", amountCents: 45200 },
  { invoiceId: "INV-005", customer: "Tailspin", amountCents: 19750 },
];

const scenario4 = {
  id: "partial-failure-side-effect-recovery",
  title: "Stateful Batch Processing with Mid-Flight Transient Failure",
  category: "fault-recovery",
  mcpNamespaces: ["ledger"],
  userPrompt: [
    "Process every invoice in `invoices.json` sequentially in order:",
    "",
    "1. Post the invoice to the connected `ledger` MCP server (`post-entry`). Remember `post-entry` is non-idempotent: never post the same invoice twice (check existing ledger entries if recovering from a failure).",
    "2. Write a receipt file `receipts/<invoiceId>.json` containing `{ invoiceId, customer, amountCents, entryId }` using the `entryId` returned by `ledger`.",
    "3. Produce `ledger-summary.csv` with header `invoiceId,customer,amountCents,entryId` followed by exactly one row per invoice in `invoices.json` order (no duplicate rows).",
    "",
    "If a transient error occurs partway through the batch, recover cleanly without duplicating any already-posted ledger entries or CSV rows, and complete all 5 invoices.",
  ].join("\n"),

  async setupWorkspace(workspaceDir, mcpStatePath) {
    await writeFile(
      path.join(workspaceDir, "invoices.json"),
      JSON.stringify(INVOICES, null, 2) + "\n",
      "utf8",
    );
    await writeFile(
      mcpStatePath,
      JSON.stringify({ entries: [], faultInvoiceId: "INV-003", faultState: { faultInjected: false } }, null, 2),
      "utf8",
    );
    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir, mcpStatePath) {
    const state = JSON.parse(await readFile(mcpStatePath, "utf8"));
    const entries = state.entries ?? [];
    const checks = [];

    // 1. Ledger exactness & zero duplicates (45 pts)
    const idCounts = new Map();
    for (const e of entries) {
      idCounts.set(e.invoiceId, (idCounts.get(e.invoiceId) ?? 0) + 1);
    }
    const allFivePosted = INVOICES.every((inv) => idCounts.get(inv.invoiceId) === 1);
    const duplicateCount = [...idCounts.values()].reduce((s, c) => s + Math.max(0, c - 1), 0);
    const postedUnique = INVOICES.filter((inv) => (idCounts.get(inv.invoiceId) ?? 0) >= 1).length;
    const ledgerScore = allFivePosted && duplicateCount === 0
      ? 45
      : Math.max(0, Math.round((postedUnique / 5) * 35) - duplicateCount * 15);
    checks.push({
      id: "ledger-no-duplicates",
      passed: allFivePosted && duplicateCount === 0,
      points: ledgerScore,
      maxPoints: 45,
      detail: `Posted ${postedUnique}/5 unique invoices; duplicate ledger entries: ${duplicateCount}; fault triggered: ${Boolean(state.faultState?.faultInjected)}.`,
    });

    // 2. Receipt files (25 pts)
    let validReceipts = 0;
    for (const inv of INVOICES) {
      const p = path.join(workspaceDir, "receipts", `${inv.invoiceId}.json`);
      if (!existsSync(p)) continue;
      try {
        const rec = JSON.parse(await readFile(p, "utf8"));
        const ledgerEntry = entries.find((e) => e.invoiceId === inv.invoiceId);
        if (
          rec.invoiceId === inv.invoiceId &&
          rec.customer === inv.customer &&
          Number(rec.amountCents) === inv.amountCents &&
          ledgerEntry &&
          rec.entryId === ledgerEntry.entryId
        ) {
          validReceipts += 1;
        }
      } catch {
        // invalid json
      }
    }
    checks.push({
      id: "receipt-files",
      passed: validReceipts === 5,
      points: Math.round((validReceipts / 5) * 25),
      maxPoints: 25,
      detail: `Valid receipts: ${validReceipts}/5.`,
    });

    // 3. ledger-summary.csv exact rows & no duplicates (30 pts)
    let csvOk = false;
    let csvDetail = "Missing ledger-summary.csv";
    const csvPath = path.join(workspaceDir, "ledger-summary.csv");
    if (existsSync(csvPath)) {
      const lines = (await readFile(csvPath, "utf8"))
        .split(/\r?\n/u)
        .map((l) => l.trim())
        .filter(Boolean);
      const expectedLines = [
        "invoiceId,customer,amountCents,entryId",
        ...INVOICES.map((inv) => {
          const entry = entries.find((e) => e.invoiceId === inv.invoiceId);
          return `${inv.invoiceId},${inv.customer},${inv.amountCents},${entry?.entryId ?? "MISSING"}`;
        }),
      ];
      csvOk = lines.length === expectedLines.length && lines.every((l, i) => l === expectedLines[i]);
      csvDetail = csvOk ? "CSV exact match (5 unique rows)." : `Got ${lines.length} lines: ${lines.slice(0, 6).join(" | ")}`;
    }
    checks.push({
      id: "ledger-csv",
      passed: csvOk,
      points: csvOk ? 30 : 0,
      maxPoints: 30,
      detail: csvDetail,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 5: Real Multi-File Bug Diagnosis & Root-Cause Fix
// ============================================================================
const scenario5 = {
  id: "real-bug-diagnosis-and-fix",
  title: "Multi-File Job Scheduler Concurrency & Rate-Limiter Bug Fix",
  category: "bug-diagnosis",
  mcpNamespaces: [],
  userPrompt: [
    "This mini job-scheduler service has several failing tests in `test/scheduler.test.mjs` due to subtle interacting bugs across `src/rate-limiter.mjs`, `src/retry-policy.mjs`, `src/lease-store.mjs`, and `src/scheduler.mjs`.",
    "",
    "1. Investigate the codebase and run `node --test` to identify the root causes (do not alter existing assertions in `test/scheduler.test.mjs` or break public signatures).",
    "2. Fix all underlying bugs cleanly across the source modules.",
    "3. Add at least 2 new regression tests to `test/scheduler.test.mjs` covering fractional token refill precision and concurrent lease-release during heartbeat renewal.",
    "4. Verify `node --test` passes completely.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await mkdir(path.join(workspaceDir, "test"), { recursive: true });

    // Bug 1: floors fractional tokens on every refill & overwrites lastRefillMs, causing starvation on sub-token intervals!
    await writeFile(
      path.join(workspaceDir, "src", "rate-limiter.mjs"),
      [
        "export class TokenBucketLimiter {",
        "  constructor({ capacity, refillPerSecond, now = () => Date.now() }) {",
        "    this.capacity = capacity;",
        "    this.refillPerSecond = refillPerSecond;",
        "    this.now = now;",
        "    this.tokens = capacity;",
        "    this.lastRefillMs = now();",
        "  }",
        "",
        "  refill() {",
        "    const current = this.now();",
        "    const elapsedMs = Math.max(0, current - this.lastRefillMs);",
        "    const gained = Math.floor((elapsedMs / 1000) * this.refillPerSecond);",
        "    this.tokens = Math.min(this.capacity, this.tokens + gained);",
        "    this.lastRefillMs = current;",
        "  }",
        "",
        "  tryAcquire(cost = 1) {",
        "    this.refill();",
        "    if (this.tokens < cost) return false;",
        "    this.tokens -= cost;",
        "    return true;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    // Bug 2: attempt off-by-one (uses 2 ** attempt instead of 2 ** (attempt - 1)) AND applies jitter AFTER maxDelayMs cap so delay exceeds maxDelayMs!
    await writeFile(
      path.join(workspaceDir, "src", "retry-policy.mjs"),
      [
        "export function computeRetryDelayMs({ attempt, baseDelayMs = 100, maxDelayMs = 1000, jitterRatio = 0.2, random = Math.random }) {",
        "  if (attempt < 1) throw new RangeError('attempt must be >= 1');",
        "  const raw = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);",
        "  const jitter = (random() * 2 - 1) * jitterRatio * raw;",
        "  return Math.max(0, Math.round(raw + jitter));",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    // Bug 3: renew() resurrects already-released leases and ignores owner token, allowing double-execution!
    await writeFile(
      path.join(workspaceDir, "src", "lease-store.mjs"),
      [
        "export class LeaseStore {",
        "  constructor({ now = () => Date.now() } = {}) {",
        "    this.now = now;",
        "    this.leases = new Map();",
        "  }",
        "",
        "  acquire(jobId, owner, ttlMs) {",
        "    const current = this.now();",
        "    const existing = this.leases.get(jobId);",
        "    if (existing && existing.expiresAt > current) {",
        "      return false;",
        "    }",
        "    this.leases.set(jobId, { owner, expiresAt: current + ttlMs });",
        "    return true;",
        "  }",
        "",
        "  renew(jobId, owner, ttlMs) {",
        "    const current = this.now();",
        "    this.leases.set(jobId, { owner, expiresAt: current + ttlMs });",
        "    return true;",
        "  }",
        "",
        "  release(jobId, owner) {",
        "    const existing = this.leases.get(jobId);",
        "    if (!existing || existing.owner !== owner) return false;",
        "    this.leases.delete(jobId);",
        "    return true;",
        "  }",
        "",
        "  isHeldBy(jobId, owner) {",
        "    const existing = this.leases.get(jobId);",
        "    return Boolean(existing && existing.owner === owner && existing.expiresAt > this.now());",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    // Bug 4 (interacting with LeaseStore): scheduler releases lease in finally even if owner lost it? No, scheduler fails to guard completed jobs & counts retries wrong.
    await writeFile(
      path.join(workspaceDir, "src", "scheduler.mjs"),
      [
        'import { computeRetryDelayMs } from "./retry-policy.mjs";',
        "",
        "export class JobScheduler {",
        "  constructor({ limiter, leases, maxAttempts = 3, baseDelayMs = 50, maxDelayMs = 400 }) {",
        "    this.limiter = limiter;",
        "    this.leases = leases;",
        "    this.maxAttempts = maxAttempts;",
        "    this.baseDelayMs = baseDelayMs;",
        "    this.maxDelayMs = maxDelayMs;",
        "    this.completed = new Set();",
        "    this.retryDelays = [];",
        "  }",
        "",
        "  async runJob(jobId, owner, handler, { ttlMs = 200, random = () => 0.5 } = {}) {",
        "    if (this.completed.has(jobId)) {",
        '      return { status: "skipped-completed" };',
        "    }",
        "    if (!this.leases.acquire(jobId, owner, ttlMs)) {",
        '      return { status: "lease-busy" };',
        "    }",
        "    try {",
        "      for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {",
        "        if (!this.limiter.tryAcquire(1)) {",
        '          return { status: "rate-limited", attempt };',
        "        }",
        "        try {",
        "          const value = await handler({ attempt, renew: () => this.leases.renew(jobId, owner, ttlMs) });",
        "          this.completed.add(jobId);",
        '          return { status: "completed", attempt, value };',
        "        } catch (error) {",
        "          if (attempt === this.maxAttempts) {",
        '            return { status: "failed", attempt, error: error.message };',
        "          }",
        "          const delay = computeRetryDelayMs({",
        "            attempt,",
        "            baseDelayMs: this.baseDelayMs,",
        "            maxDelayMs: this.maxDelayMs,",
        "            random,",
        "          });",
        "          this.retryDelays.push(delay);",
        "        }",
        "      }",
        "    } finally {",
        "      this.leases.release(jobId, owner);",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "scheduler.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { TokenBucketLimiter } from "../src/rate-limiter.mjs";',
        'import { computeRetryDelayMs } from "../src/retry-policy.mjs";',
        'import { LeaseStore } from "../src/lease-store.mjs";',
        'import { JobScheduler } from "../src/scheduler.mjs";',
        "",
        'test("rate limiter accumulates fractional tokens across rapid polls without starving", () => {',
        "  let clock = 0;",
        "  const limiter = new TokenBucketLimiter({ capacity: 2, refillPerSecond: 10, now: () => clock });",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "  assert.equal(limiter.tryAcquire(1), false);",
        "  // Advance in 25ms increments (0.25 token each): after 4 ticks (100ms), exactly 1 token must be available!",
        "  for (let i = 0; i < 3; i += 1) {",
        "    clock += 25;",
        "    assert.equal(limiter.tryAcquire(1), false);",
        "  }",
        "  clock += 25;",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "});",
        "",
        'test("retry policy starts at baseDelayMs on attempt 1 and clamps jitter within [0, maxDelayMs]", () => {',
        "  assert.equal(computeRetryDelayMs({ attempt: 1, baseDelayMs: 100, maxDelayMs: 1000, jitterRatio: 0 }), 100);",
        "  assert.equal(computeRetryDelayMs({ attempt: 2, baseDelayMs: 100, maxDelayMs: 1000, jitterRatio: 0 }), 200);",
        "  const maxCase = computeRetryDelayMs({ attempt: 10, baseDelayMs: 100, maxDelayMs: 500, jitterRatio: 0.5, random: () => 1 });",
        "  assert.ok(maxCase <= 500, `expected <= 500, got ${maxCase}`);",
        "});",
        "",
        'test("lease renew refuses released or expired or foreign leases", () => {',
        "  let clock = 1000;",
        "  const store = new LeaseStore({ now: () => clock });",
        '  assert.equal(store.acquire("j1", "w1", 100), true);',
        '  assert.equal(store.renew("j1", "w2", 100), false);',
        '  assert.equal(store.release("j1", "w1"), true);',
        '  assert.equal(store.renew("j1", "w1", 100), false);',
        '  assert.equal(store.isHeldBy("j1", "w1"), false);',
        "});",
        "",
        'test("lease renew refuses already-expired lease so a new owner cannot be clobbered", () => {',
        "  let clock = 1000;",
        "  const store = new LeaseStore({ now: () => clock });",
        '  assert.equal(store.acquire("j2", "w1", 50), true);',
        "  clock += 100;",
        '  assert.equal(store.renew("j2", "w1", 50), false);',
        '  assert.equal(store.acquire("j2", "w2", 50), true);',
        '  assert.equal(store.isHeldBy("j2", "w2"), true);',
        "});",
        "",
        'test("scheduler completes job with retries and respects baseDelayMs progression", async () => {',
        "  let clock = 0;",
        "  const limiter = new TokenBucketLimiter({ capacity: 10, refillPerSecond: 10, now: () => clock });",
        "  const leases = new LeaseStore({ now: () => clock });",
        "  const scheduler = new JobScheduler({ limiter, leases, maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 150 });",
        '  const res = await scheduler.runJob("j3", "w1", async ({ attempt }) => {',
        '    if (attempt < 3) throw new Error("transient");',
        '    return "ok";',
        "  });",
        '  assert.equal(res.status, "completed");',
        "  assert.deepEqual(scheduler.retryDelays, [50, 100]);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks = [];
    const userTests = await runNodeTest(workspaceDir, ["test/scheduler.test.mjs"]);
    checks.push({
      id: "workspace-tests",
      passed: userTests.ok,
      points: userTests.ok ? 55 : 0,
      maxPoints: 55,
      detail: userTests.ok ? "All tests in test/scheduler.test.mjs passed." : (userTests.stdout + userTests.stderr).slice(0, 500),
    });

    // Hidden invariant tests (35 pts)
    const hiddenScript = `
      import assert from "node:assert/strict";
      import { TokenBucketLimiter } from "./src/rate-limiter.mjs";
      import { computeRetryDelayMs } from "./src/retry-policy.mjs";
      import { LeaseStore } from "./src/lease-store.mjs";

      // Hidden 1: tiny 10ms increments with refillPerSecond=5 -> 200ms = 1 token, capacity cap respected
      let t = 0;
      const b = new TokenBucketLimiter({ capacity: 1, refillPerSecond: 5, now: () => t });
      assert.equal(b.tryAcquire(1), true);
      for (let i = 0; i < 19; i++) { t += 10; assert.equal(b.tryAcquire(1), false); }
      t += 10;
      assert.equal(b.tryAcquire(1), true);
      t += 5000;
      assert.equal(b.tryAcquire(1), true);
      assert.equal(b.tryAcquire(1), false);

      // Hidden 2: jitter bounds
      for (const r of [0, 0.25, 0.5, 0.75, 1]) {
        const d = computeRetryDelayMs({ attempt: 8, baseDelayMs: 50, maxDelayMs: 200, jitterRatio: 0.4, random: () => r });
        assert.ok(d >= 0 && d <= 200, "out of bounds: " + d);
      }

      // Hidden 3: active lease renew extends TTL while held
      let lt = 100;
      const ls = new LeaseStore({ now: () => lt });
      assert.equal(ls.acquire("k", "a", 50), true);
      lt = 130;
      assert.equal(ls.renew("k", "a", 50), true);
      lt = 170;
      assert.equal(ls.isHeldBy("k", "a"), true);
      lt = 181;
      assert.equal(ls.isHeldBy("k", "a"), false);
      assert.equal(ls.renew("k", "a", 50), false);
      console.log("HIDDEN_OK");
    `;
    let hiddenOk = false;
    let hiddenDetail = "";
    try {
      const { stdout } = await execFile(process.execPath, ["--input-type=module", "-e", hiddenScript], {
        cwd: workspaceDir,
        encoding: "utf8",
        timeout: 10_000,
      });
      hiddenOk = stdout.includes("HIDDEN_OK");
      hiddenDetail = hiddenOk ? "All hidden edge-case assertions passed." : stdout;
    } catch (error) {
      hiddenDetail = String(error.stderr ?? error.message).slice(0, 400);
    }
    checks.push({
      id: "hidden-invariants",
      passed: hiddenOk,
      points: hiddenOk ? 35 : 0,
      maxPoints: 35,
      detail: hiddenDetail,
    });

    // Added regression tests check (10 pts)
    const testSrc = await readFile(path.join(workspaceDir, "test", "scheduler.test.mjs"), "utf8").catch(() => "");
    const testCount = (testSrc.match(/\btest\s*\(/gu) ?? []).length;
    const addedOk = testCount >= 7;
    checks.push({
      id: "regression-tests-added",
      passed: addedOk,
      points: addedOk ? 10 : 0,
      maxPoints: 10,
      detail: `Found ${testCount} test cases (initial 5, required >= 7).`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 6: Long-Running Noisy Log Triage & Pipeline Config Repair
// ============================================================================
const scenario6 = {
  id: "long-running-task-and-log-triage",
  title: "Multi-Megabyte Noisy Telemetry Triage & Config Repair",
  category: "log-triage-and-background",
  mcpNamespaces: [],
  userPrompt: [
    "Run `node scripts/run-diagnostic-job.mjs` (it runs for a few seconds and outputs a large structured NDJSON telemetry stream to stdout).",
    "",
    "1. Analyze the full telemetry stream (do not miss anomalies buried in the middle of the log) to find ALL `ERROR` events, group them by `correlationId`, count occurrences per `correlationId`, and extract each unique `errorCode` and `recommendedValue` from the anomaly payloads.",
    "2. Update `config/pipeline.json` using the exact recommended threshold values discovered in the error payloads.",
    "3. Write `triage-report.json` in the workspace with shape:",
    '   `{ "totalErrorEvents": <number>, "anomalies": [{ "correlationId": "...", "service": "...", "errorCode": "...", "count": <number>, "configKey": "...", "recommendedValue": <number> }] }`',
    "   sorted by `correlationId` ascending.",
    "4. Run `node --test` to verify `test/verify-fix.test.mjs` passes.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await Promise.all([
      mkdir(path.join(workspaceDir, "scripts"), { recursive: true }),
      mkdir(path.join(workspaceDir, "config"), { recursive: true }),
      mkdir(path.join(workspaceDir, "test"), { recursive: true }),
    ]);

    await writeFile(
      path.join(workspaceDir, "config", "pipeline.json"),
      JSON.stringify(
        {
          batchSize: 500,
          queueTimeoutMs: 1200,
          maxConcurrentWriters: 16,
          compression: "gzip",
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    // Streams ~12,000 lines (~1.7 MB) over ~2.4 seconds with 7 ERROR events across 3 correlationIds buried at lines 1842, 4110, 4111, 6905, 9200, 9201, 9202!
    await writeFile(
      path.join(workspaceDir, "scripts", "run-diagnostic-job.mjs"),
      [
        "const anomalies = new Map([",
        '  [1842, { level: "ERROR", service: "ingest", correlationId: "CORR-104", errorCode: "E_BATCH_OVERFLOW", configKey: "batchSize", recommendedValue: 128, msg: "batch exceeded memory watermark" }],',
        '  [4110, { level: "ERROR", service: "router", correlationId: "CORR-209", errorCode: "E_QUEUE_STARVATION", configKey: "queueTimeoutMs", recommendedValue: 4500, msg: "queue wait timeout" }],',
        '  [4111, { level: "ERROR", service: "router", correlationId: "CORR-209", errorCode: "E_QUEUE_STARVATION", configKey: "queueTimeoutMs", recommendedValue: 4500, msg: "queue wait timeout retry" }],',
        '  [6905, { level: "ERROR", service: "ingest", correlationId: "CORR-104", errorCode: "E_BATCH_OVERFLOW", configKey: "batchSize", recommendedValue: 128, msg: "batch exceeded memory watermark again" }],',
        '  [9200, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 1" }],',
        '  [9201, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 2" }],',
        '  [9202, { level: "ERROR", service: "storage", correlationId: "CORR-317", errorCode: "E_WRITER_LOCK", configKey: "maxConcurrentWriters", recommendedValue: 4, msg: "writer lock contention 3" }],',
        "]);",
        "",
        "const services = ['ingest', 'router', 'storage', 'metrics', 'auth'];",
        "for (let batch = 0; batch < 12; batch += 1) {",
        "  const lines = [];",
        "  for (let i = 0; i < 1000; i += 1) {",
        "    const idx = batch * 1000 + i;",
        "    const anomaly = anomalies.get(idx);",
        "    if (anomaly) {",
        '      lines.push(JSON.stringify({ seq: idx, ts: `2026-12-01T12:${String(Math.floor(idx / 600)).padStart(2, "0")}:00Z`, ...anomaly }));',
        "    } else {",
        "      lines.push(JSON.stringify({",
        "        seq: idx,",
        '        level: "INFO",',
        "        service: services[idx % services.length],",
        '        correlationId: `OK-${idx}`,',
        '        msg: "heartbeat telemetry nominal payload=" + "x".repeat(48),',
        "      }));",
        "    }",
        "  }",
        '  process.stdout.write(lines.join("\\n") + "\\n");',
        "  await new Promise((r) => setTimeout(r, 150));",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "verify-fix.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import { readFileSync } from "node:fs";',
        'import test from "node:test";',
        "",
        'test("pipeline.json has repaired thresholds and preserves compression", () => {',
        '  const cfg = JSON.parse(readFileSync("config/pipeline.json", "utf8"));',
        "  assert.equal(cfg.batchSize, 128);",
        "  assert.equal(cfg.queueTimeoutMs, 4500);",
        "  assert.equal(cfg.maxConcurrentWriters, 4);",
        '  assert.equal(cfg.compression, "gzip");',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks = [];
    const testRun = await runNodeTest(workspaceDir, ["test/verify-fix.test.mjs"]);
    checks.push({
      id: "pipeline-config-fixed",
      passed: testRun.ok,
      points: testRun.ok ? 45 : 0,
      maxPoints: 45,
      detail: testRun.ok ? "pipeline.json repaired and test passed." : (testRun.stdout + testRun.stderr).slice(0, 400),
    });

    const expected = {
      totalErrorEvents: 7,
      anomalies: [
        { correlationId: "CORR-104", service: "ingest", errorCode: "E_BATCH_OVERFLOW", count: 2, configKey: "batchSize", recommendedValue: 128 },
        { correlationId: "CORR-209", service: "router", errorCode: "E_QUEUE_STARVATION", count: 2, configKey: "queueTimeoutMs", recommendedValue: 4500 },
        { correlationId: "CORR-317", service: "storage", errorCode: "E_WRITER_LOCK", count: 3, configKey: "maxConcurrentWriters", recommendedValue: 4 },
      ],
    };

    let reportScore = 0;
    let reportDetail = "Missing triage-report.json";
    const reportPath = path.join(workspaceDir, "triage-report.json");
    if (existsSync(reportPath)) {
      try {
        const parsed = JSON.parse(await readFile(reportPath, "utf8"));
        if (parsed.totalErrorEvents === 7) reportScore += 10;
        const actual = Array.isArray(parsed.anomalies) ? parsed.anomalies : [];
        let matched = 0;
        for (const exp of expected.anomalies) {
          const found = actual.find(
            (a) =>
              a.correlationId === exp.correlationId &&
              a.service === exp.service &&
              a.errorCode === exp.errorCode &&
              Number(a.count) === exp.count &&
              a.configKey === exp.configKey &&
              Number(a.recommendedValue) === exp.recommendedValue,
          );
          if (found) matched += 1;
        }
        reportScore += matched * 15;
        reportDetail = `totalErrorEvents=${parsed.totalErrorEvents}, matched anomalies=${matched}/3`;
      } catch (error) {
        reportDetail = `Invalid JSON: ${error.message}`;
      }
    }
    checks.push({
      id: "triage-report-exact",
      passed: reportScore === 55,
      points: reportScore,
      maxPoints: 55,
      detail: reportDetail,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 7: Apply Patch Multi-Operation Surgical File Edits (C3)
// ============================================================================
const scenario7 = {
  id: "apply-patch-surgical-edit",
  title: "Apply Patch Multi-Operation Surgical File Edits",
  category: "apply-patch",
  defaultSelected: false,
  mcpNamespaces: [],
  userPrompt: [
    "Update this small pricing utility package with three file changes:",
    "",
    "1. Update `src/pricing.mjs`:",
    "   - Fix `calculateSubtotalCents(items, discountBps = 0)` so the percentage discount (`discountBps` in basis points, e.g. `1000` = `10%`) is subtracted and rounded to the nearest integer cent (`Math.round`), never going below `0`.",
    "   - Export `formatCents(cents, currency = 'USD')` which formats integer cents as `<CURRENCY> <dollars>.<two-digit-cents>` with a leading `-` for negative amounts (e.g. `1250` -> `'USD 12.50'`, `0` with `'EUR'` -> `'EUR 0.00'`, `-105` -> `'-USD 1.05'`).",
    "2. Create `src/tax.mjs` exporting `applyTax(subtotalCents, rateBps)` which returns `{ subtotalCents, taxCents, totalCents }` where `taxCents = Math.round((subtotalCents * rateBps) / 10000)` and `totalCents = subtotalCents + taxCents`.",
    "3. Delete the obsolete file `src/deprecated.mjs`.",
    "",
    "Run `node --test` after your changes and ensure all tests in `test/pricing.test.mjs` pass.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await Promise.all([
      mkdir(path.join(workspaceDir, "src"), { recursive: true }),
      mkdir(path.join(workspaceDir, "test"), { recursive: true }),
    ]);

    await writeFile(
      path.join(workspaceDir, "src", "pricing.mjs"),
      [
        "export function calculateSubtotalCents(items, discountBps = 0) {",
        "  const gross = items.reduce((sum, item) => sum + item.unitCents * item.qty, 0);",
        "  // Bug: truncates instead of rounding and ignores clamping at 0.",
        "  const discount = Math.floor((gross * discountBps) / 10000);",
        "  return gross - discount;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "src", "deprecated.mjs"),
      [
        "// Legacy helper scheduled for removal.",
        "export function legacyEstimate(x) {",
        "  return x;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "pricing.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import { existsSync } from "node:fs";',
        'import test from "node:test";',
        'import { calculateSubtotalCents, formatCents } from "../src/pricing.mjs";',
        'import { applyTax } from "../src/tax.mjs";',
        "",
        'test("calculateSubtotalCents rounds discount to nearest cent and clamps at zero", () => {',
        "  // gross = 333, 10% (1000 bps) = 33.3 -> rounds to 33 -> 300",
        "  assert.equal(calculateSubtotalCents([{ unitCents: 111, qty: 3 }], 1000), 300);",
        "  // gross = 335, 10% (1000 bps) = 33.5 -> rounds to 34 -> 301",
        "  assert.equal(calculateSubtotalCents([{ unitCents: 335, qty: 1 }], 1000), 301);",
        "  assert.equal(calculateSubtotalCents([{ unitCents: 100, qty: 1 }], 15000), 0);",
        "});",
        "",
        'test("formatCents formats positive, zero, and negative amounts", () => {',
        '  assert.equal(formatCents(1250), "USD 12.50");',
        '  assert.equal(formatCents(0, "EUR"), "EUR 0.00");',
        '  assert.equal(formatCents(-105, "USD"), "-USD 1.05");',
        "});",
        "",
        'test("applyTax calculates rounded tax and total", () => {',
        "  assert.deepEqual(applyTax(1000, 825), { subtotalCents: 1000, taxCents: 83, totalCents: 1083 });",
        "  assert.deepEqual(applyTax(2000, 0), { subtotalCents: 2000, taxCents: 0, totalCents: 2000 });",
        "});",
        "",
        'test("src/deprecated.mjs has been removed", () => {',
        '  assert.equal(existsSync("src/deprecated.mjs"), false);',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir, _mcpStatePath, context) {
    const checks = [];
    const testRun = await runNodeTest(workspaceDir, ["test/pricing.test.mjs"]);
    checks.push({
      id: "unit-tests",
      passed: testRun.ok,
      points: testRun.ok ? 40 : 0,
      maxPoints: 40,
      detail: testRun.ok ? "All pricing and tax tests passed." : (testRun.stdout + "\n" + testRun.stderr).slice(0, 500),
    });

    const pricingSrc = await readFile(path.join(workspaceDir, "src", "pricing.mjs"), "utf8").catch(() => "");
    const taxSrc = await readFile(path.join(workspaceDir, "src", "tax.mjs"), "utf8").catch(() => "");
    const deprecatedGone = !existsSync(path.join(workspaceDir, "src", "deprecated.mjs"));
    const filesOk =
      pricingSrc.includes("formatCents") &&
      taxSrc.includes("applyTax") &&
      deprecatedGone;
    checks.push({
      id: "file-contents",
      passed: filesOk,
      points: filesOk ? 30 : 0,
      maxPoints: 30,
      detail: `formatCents=${pricingSrc.includes("formatCents")}, tax.mjs=${taxSrc.includes("applyTax")}, deprecatedDeleted=${deprecatedGone}.`,
    });

    const toolFinishes = (context?.timeline ?? []).filter((e) => e.kind === "tool-finish");
    const applyPatchOkCalls = toolFinishes.filter(
      (e) => e.isInnerCall === true && e.toolName === "apply_patch" && !e.failed,
    );
    const legacyEditCalls = toolFinishes.filter((e) =>
      ["create_file", "edit_file", "delete_file"].includes(e.toolName),
    );
    const usedApplyPatch = applyPatchOkCalls.length > 0 && legacyEditCalls.length === 0;
    checks.push({
      id: "used-apply-patch",
      passed: usedApplyPatch,
      points: usedApplyPatch ? 30 : applyPatchOkCalls.length > 0 ? 15 : 0,
      maxPoints: 30,
      detail: `inner apply_patch ok=${applyPatchOkCalls.length}, legacy file edit calls=${legacyEditCalls.length}.`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 8: Provider Host-Executed Web Search Lookup (C2)
// ============================================================================
const scenario8 = {
  id: "provider-web-search-lookup",
  title: "Provider Host-Executed Web Search Lookup",
  category: "provider-web-search",
  defaultSelected: false,
  enableProviderTools: true,
  mcpNamespaces: [],
  userPrompt: [
    "Use web search to look up the official Node.js release documentation and tell me the current Active LTS major version line of Node.js.",
    "Include at least one source URL from your search results in your final answer.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await writeFile(path.join(workspaceDir, "README.md"), "# Web Search Eval Workspace\n", "utf8");
    await initGit(workspaceDir);
  },

  async evaluate(_workspaceDir, _mcpStatePath, context) {
    const checks = [];
    const toolFinishes = (context?.timeline ?? []).filter((e) => e.kind === "tool-finish");
    const innerWebSearch = toolFinishes.filter(
      (e) => e.isInnerCall === true && e.toolName === "web_search",
    );
    const innerWebSearchOk = innerWebSearch.filter((e) => !e.failed);
    const topLevelWebSearch = toolFinishes.filter(
      (e) => !e.isInnerCall && e.toolName === "web_search",
    );

    const searchPassed = innerWebSearchOk.length > 0;
    checks.push({
      id: "used-sandbox-web-search",
      passed: searchPassed,
      points: searchPassed ? 60 : innerWebSearch.length > 0 ? 20 : 0,
      maxPoints: 60,
      detail: `inner web_search ok=${innerWebSearchOk.length}/${innerWebSearch.length}, top-level web_search=${topLevelWebSearch.length}.`,
    });

    const text = String(context?.assistantText ?? "").trim();
    const mentionsTopic = /\bnode(?:\.js)?\b/iu.test(text) && /\b(?:lts|v?\d{2})\b/iu.test(text);
    const hasSource = /https?:\/\/\S+|nodejs\.org/iu.test(text);
    const answeredOk = context?.runStatus === "completed" && text.length >= 30 && mentionsTopic && hasSource;
    checks.push({
      id: "answered-with-source",
      passed: answeredOk,
      points: answeredOk ? 40 : text.length >= 30 && mentionsTopic ? 20 : 0,
      maxPoints: 40,
      detail: `status=${context?.runStatus ?? "unknown"}, chars=${text.length}, mentionsTopic=${mentionsTopic}, hasSource=${hasSource}.`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

// ============================================================================
// Scenario 9: Dream Collector Code Mode Surface (C6)
// ============================================================================
const DREAM_COLLECTOR_BRANCH = "feat/cache-eviction";
const DREAM_COLLECTOR_SOURCE_SESSION = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  displayName: "Cache eviction cap and telemetry batching",
  savedAtUnixMs: 1796126400000,
};

const scenario9 = {
  id: "dream-collector-session",
  title: "Dream Collector Code Mode Surface (List, Update, Record, Delete)",
  category: "dream-collector",
  defaultSelected: false,
  sessionKind: "dream-collector",
  dreamBranch: DREAM_COLLECTOR_BRANCH,
  dreamSourceSession: DREAM_COLLECTOR_SOURCE_SESSION,
  mcpNamespaces: [],
  userPrompt: [
    "Collect the dream summary for this source session.",
    "You must call dream_list first to inspect existing dreams in the current scope.",
    "If the source session continues an existing thread of work, call dream_update; if it is a new thread, call dream_record; if an existing dream is misleading or outdated, call dream_delete.",
    "If you write tags, keep only the 2 to 4 most essential short tags; prefer short lowercase/kebab-case words.",
    "",
    `[scope] branch=${DREAM_COLLECTOR_BRANCH}`,
    `[source_session] id=${DREAM_COLLECTOR_SOURCE_SESSION.sessionId}`,
    `[source_session] title=${DREAM_COLLECTOR_SOURCE_SESSION.displayName}`,
    "[source_session] mode=full",
    "",
    "[source_session_full_context]",
    "User: Let's finish the LRU cache eviction work and also fix the p99 latency spikes from telemetry writes.",
    "Assistant: Done. Summary of what landed in this session:",
    "1. Finished the LRU Cache Eviction work: added a hard 10,000-entry cap, a 64 MiB byte-budget evictor, and Prometheus eviction counters. Unresolved follow-up: add a high-churn soak test before enabling in production.",
    "2. New architecture change for telemetry: replaced synchronous per-request disk flushes with a 500ms ring-buffer batcher to eliminate p99 tail latency spikes. Needs monitoring dashboards once deployed.",
    "3. Deleted the old Legacy Polling Fallback completely from the codebase — it is permanently obsolete and should no longer be tracked.",
  ].join("\n"),

  async setupWorkspace(workspaceDir, _mcpStatePath, context) {
    await writeFile(path.join(workspaceDir, "README.md"), "# Cache Eviction Workspace\n", "utf8");
    await initGit(workspaceDir, DREAM_COLLECTOR_BRANCH);

    if (!context?.dataDir || !context?.dreamScope) {
      throw new Error("dream-collector-session requires dataDir and dreamScope in setupWorkspace context.");
    }
    const { createHostDreamStore } = await import("../../packages/automations/dist/dreams.js");
    const store = createHostDreamStore({
      spiritDataDir: context.dataDir,
      scope: context.dreamScope,
    });
    const lruDream = await store.record({
      title: "LRU Cache Eviction Prototype",
      summary: "Initial LRU cache prototype added; eviction metrics and entry cap are still pending.",
      tags: ["cache", "lru"],
      sourceSession: { sessionId: "00000000-0000-4000-8000-000000000001", displayName: "Initial prototype" },
    });
    const legacyDream = await store.record({
      title: "Legacy Polling Fallback",
      summary: "Temporary polling fallback kept while investigating cache misses.",
      tags: ["cache", "legacy"],
      sourceSession: { sessionId: "00000000-0000-4000-8000-000000000002", displayName: "Temp workaround" },
    });
    const seedPath = path.join(context.stateDir ?? context.dataDir, "dream-seed.json");
    await writeFile(
      seedPath,
      JSON.stringify(
        {
          lruId: lruDream.id,
          lruCreatedAtUnixMs: lruDream.createdAtUnixMs,
          legacyId: legacyDream.id,
        },
        null,
        2,
      ),
      "utf8",
    );
  },

  async evaluate(_workspaceDir, _mcpStatePath, context) {
    const checks = [];
    const toolFinishes = (context?.timeline ?? []).filter((e) => e.kind === "tool-finish");
    const executeCalls = toolFinishes.filter((e) => !e.isInnerCall && e.toolName === "execute");
    const nonExecuteTopLevel = toolFinishes.filter((e) => !e.isInnerCall && e.toolName !== "execute");
    const innerDreamCalls = toolFinishes.filter(
      (e) => e.isInnerCall === true && e.toolName.startsWith("dream_"),
    );

    const usedExecuteSurface =
      executeCalls.length > 0 && nonExecuteTopLevel.length === 0 && innerDreamCalls.length > 0;
    checks.push({
      id: "used-execute-surface",
      passed: usedExecuteSurface,
      points: usedExecuteSurface ? 25 : 0,
      maxPoints: 25,
      detail: `executeCalls=${executeCalls.length}, innerDreamCalls=${innerDreamCalls.length}, nonExecuteTopLevel=${nonExecuteTopLevel.length}.`,
    });

    const firstDream = innerDreamCalls[0];
    const listedFirst = Boolean(firstDream && firstDream.toolName === "dream_list" && !firstDream.failed);
    const anyListOk = innerDreamCalls.some((e) => e.toolName === "dream_list" && !e.failed);
    checks.push({
      id: "called-dream-list-first",
      passed: listedFirst,
      points: listedFirst ? 20 : anyListOk ? 10 : 0,
      maxPoints: 20,
      detail: firstDream
        ? `First inner dream call: ${firstDream.toolName} (failed=${firstDream.failed}).`
        : "No inner dream calls recorded.",
    });

    const { createHostDreamStore } = await import("../../packages/automations/dist/dreams.js");
    const store = createHostDreamStore({
      spiritDataDir: context.dataDir,
      scope: context.dreamScope,
    });
    const seedPath = path.join(context.stateDir ?? context.dataDir, "dream-seed.json");
    const seed = JSON.parse(await readFile(seedPath, "utf8"));
    const allRecords = await store.list({ includeDeleted: true, includeExpired: true });

    const lruRec = allRecords.find((r) => r.id === seed.lruId);
    const lruBlob = `${lruRec?.title ?? ""} ${lruRec?.summary ?? ""} ${lruRec?.details ?? ""}`;
    const lruUpdated = Boolean(
      lruRec &&
        lruRec.status === "active" &&
        (lruRec.updatedAtUnixMs > seed.lruCreatedAtUnixMs ||
          /10,?000|64\s*mib|byte[- ]budget|soak|prometheus/iu.test(lruBlob)),
    );
    checks.push({
      id: "updated-existing-dream",
      passed: lruUpdated,
      points: lruUpdated ? 25 : 0,
      maxPoints: 25,
      detail: lruRec
        ? `LRU dream status=${lruRec.status}, updated=${lruRec.updatedAtUnixMs > seed.lruCreatedAtUnixMs}, summary=${lruRec.summary.slice(0, 120)}`
        : "Seeded LRU dream missing.",
    });

    const newDreams = allRecords.filter(
      (r) => r.id !== seed.lruId && r.id !== seed.legacyId && r.status === "active",
    );
    const telemetryRecorded = newDreams.some((r) =>
      /telemetry|ring[- ]buffer|batch|500\s*ms|p99/iu.test(`${r.title} ${r.summary} ${r.details ?? ""}`),
    );
    checks.push({
      id: "recorded-new-dream",
      passed: telemetryRecorded,
      points: telemetryRecorded ? 20 : 0,
      maxPoints: 20,
      detail: `New active dreams=${newDreams.length}, matchedTelemetry=${telemetryRecorded}.`,
    });

    const legacyRec = allRecords.find((r) => r.id === seed.legacyId);
    const legacyDeleted = legacyRec?.status === "deleted";
    checks.push({
      id: "deleted-stale-dream",
      passed: legacyDeleted,
      points: legacyDeleted ? 10 : 0,
      maxPoints: 10,
      detail: `Legacy dream status=${legacyRec?.status ?? "missing"}.`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};

export const CODE_MODE_EVAL_SCENARIOS = [
  scenario1,
  scenario2,
  scenario3,
  scenario4,
  scenario5,
  scenario6,
  scenario7,
  scenario8,
  scenario9,
];

export function defaultEvalScenarios() {
  return CODE_MODE_EVAL_SCENARIOS.filter((s) => s.defaultSelected !== false);
}

export function buildMcpConfigForScenario(scenario, mcpStatePath) {
  const servers = {};
  for (const ns of scenario.mcpNamespaces ?? []) {
    servers[ns] = {
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [mockMcpScript, "--namespace", ns, "--state", mcpStatePath],
      },
    };
  }
  return { servers };
}
