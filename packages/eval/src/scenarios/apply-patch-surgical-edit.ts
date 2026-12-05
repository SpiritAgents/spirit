import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit, runNodeTest } from "./helpers.js";

export const applyPatchSurgicalEditScenario: EvalScenario = {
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
        "  assert.equal(calculateSubtotalCents([{ unitCents: 111, qty: 3 }], 1000), 300);",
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
    const checks: EvalCheckResult[] = [];
    const testRun = await runNodeTest(workspaceDir, ["test/pricing.test.mjs"]);
    checks.push({
      id: "unit-tests",
      passed: testRun.ok,
      points: testRun.ok ? 40 : 0,
      maxPoints: 40,
      detail: testRun.ok
        ? "All pricing and tax tests passed."
        : `${testRun.stdout}\n${testRun.stderr}`.slice(0, 500),
    });

    const pricingSrc = await readFile(path.join(workspaceDir, "src", "pricing.mjs"), "utf8").catch(
      () => "",
    );
    const taxSrc = await readFile(path.join(workspaceDir, "src", "tax.mjs"), "utf8").catch(
      () => "",
    );
    const deprecatedGone = !existsSync(path.join(workspaceDir, "src", "deprecated.mjs"));
    const filesOk =
      pricingSrc.includes("formatCents") && taxSrc.includes("applyTax") && deprecatedGone;
    checks.push({
      id: "file-contents",
      passed: filesOk,
      points: filesOk ? 30 : 0,
      maxPoints: 30,
      detail: `formatCents=${pricingSrc.includes("formatCents")}, tax.mjs=${taxSrc.includes("applyTax")}, deprecatedDeleted=${deprecatedGone}.`,
    });

    const toolFinishes = context.timeline.filter((e) => e.kind === "tool-finish");
    const applyPatchOkCalls = toolFinishes.filter(
      (e) => e.isInnerCall && e.toolName === "apply_patch" && !e.failed,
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
