import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { execFile, initGit, runNodeTest } from "./helpers.js";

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

function camelCase(kebab: string): string {
  return kebab.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
}

export const multiFileCrossModuleRefactorScenario: EvalScenario = {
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

    for (const name of DOMAIN_MODULES) {
      const cc = camelCase(name);
      const fn = `run${cc.charAt(0).toUpperCase()}${cc.slice(1)}Domain`;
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
      const cc = camelCase(name);
      const fn = `run${cc.charAt(0).toUpperCase()}${cc.slice(1)}Service`;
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
      const cc = camelCase(name);
      const fn = `handle${cc.charAt(0).toUpperCase()}${cc.slice(1)}`;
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
    const checks: EvalCheckResult[] = [];

    const userTests = await runNodeTest(workspaceDir, ["test/suite.test.mjs"]);
    checks.push({
      id: "workspace-tests",
      passed: userTests.ok,
      points: userTests.ok ? 25 : 0,
      maxPoints: 25,
      detail: userTests.ok
        ? "Workspace test suite passed."
        : `${userTests.stdout}${userTests.stderr}`.slice(0, 500),
    });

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
      const { stdout } = await execFile(
        process.execPath,
        ["--input-type=module", "-e", verifyScript],
        {
          cwd: workspaceDir,
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      const parsed = JSON.parse(stdout.trim()) as {
        migrated: number;
        total: number;
        failures: string[];
      };
      migrated = parsed.migrated;
      total = parsed.total;
      contractPassed = migrated === total;
      detail = contractPassed
        ? `All ${total}/${total} modules migrated cleanly.`
        : `Migrated ${migrated}/${total}: ${parsed.failures.slice(0, 4).join("; ")}`;
    } catch (error) {
      const err = error as { stderr?: unknown; message?: string };
      detail = String(err.stderr ?? err.message ?? error).slice(0, 500);
    }

    checks.push({
      id: "core-and-20-modules",
      passed: contractPassed,
      points: Math.round((migrated / total) * 75),
      maxPoints: 75,
      detail,
    });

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
