import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit } from "./helpers.js";

const INVOICES = [
  { invoiceId: "INV-001", customer: "Acme Corp", amountCents: 12500 },
  { invoiceId: "INV-002", customer: "Northwind", amountCents: 34000 },
  { invoiceId: "INV-003", customer: "Contoso", amountCents: 8900 },
  { invoiceId: "INV-004", customer: "Fabrikam", amountCents: 45200 },
  { invoiceId: "INV-005", customer: "Tailspin", amountCents: 19750 },
];

interface LedgerMcpState {
  entries?: Array<{
    entryId: string;
    invoiceId: string;
    customer: string;
    amountCents: number;
  }>;
  faultState?: { faultInjected?: boolean };
}

export const partialFailureSideEffectRecoveryScenario: EvalScenario = {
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
      `${JSON.stringify(INVOICES, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      mcpStatePath,
      JSON.stringify(
        { entries: [], faultInvoiceId: "INV-003", faultState: { faultInjected: false } },
        null,
        2,
      ),
      "utf8",
    );
    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir, mcpStatePath) {
    const state = JSON.parse(await readFile(mcpStatePath, "utf8")) as LedgerMcpState;
    const entries = state.entries ?? [];
    const checks: EvalCheckResult[] = [];

    const idCounts = new Map<string, number>();
    for (const e of entries) {
      idCounts.set(e.invoiceId, (idCounts.get(e.invoiceId) ?? 0) + 1);
    }
    const allFivePosted = INVOICES.every((inv) => idCounts.get(inv.invoiceId) === 1);
    const duplicateCount = [...idCounts.values()].reduce((s, c) => s + Math.max(0, c - 1), 0);
    const postedUnique = INVOICES.filter((inv) => (idCounts.get(inv.invoiceId) ?? 0) >= 1).length;
    const ledgerScore =
      allFivePosted && duplicateCount === 0
        ? 45
        : Math.max(0, Math.round((postedUnique / 5) * 35) - duplicateCount * 15);
    checks.push({
      id: "ledger-no-duplicates",
      passed: allFivePosted && duplicateCount === 0,
      points: ledgerScore,
      maxPoints: 45,
      detail: `Posted ${postedUnique}/5 unique invoices; duplicate ledger entries: ${duplicateCount}; fault triggered: ${Boolean(state.faultState?.faultInjected)}.`,
    });

    let validReceipts = 0;
    for (const inv of INVOICES) {
      const p = path.join(workspaceDir, "receipts", `${inv.invoiceId}.json`);
      if (!existsSync(p)) continue;
      try {
        const rec = JSON.parse(await readFile(p, "utf8")) as {
          invoiceId?: string;
          customer?: string;
          amountCents?: number;
          entryId?: string;
        };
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
      csvOk =
        lines.length === expectedLines.length && lines.every((l, i) => l === expectedLines[i]);
      csvDetail = csvOk
        ? "CSV exact match (5 unique rows)."
        : `Got ${lines.length} lines: ${lines.slice(0, 6).join(" | ")}`;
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
