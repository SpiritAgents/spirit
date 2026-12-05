import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit } from "./helpers.js";

function buildMcpState() {
  const clockReferenceIso = "2026-12-01T12:00:00Z";
  const deployments = [
    {
      deploymentId: "DEP-101",
      service: "checkout",
      environment: "production",
      status: "degraded",
      deployedAt: "2026-12-01T08:30:00Z",
    },
    {
      deploymentId: "DEP-102",
      service: "search",
      environment: "production",
      status: "failed",
      deployedAt: "2026-11-30T18:00:00Z",
    },
    {
      deploymentId: "DEP-103",
      service: "billing",
      environment: "production",
      status: "healthy",
      deployedAt: "2026-12-01T09:00:00Z",
    },
    {
      deploymentId: "DEP-104",
      service: "auth",
      environment: "staging",
      status: "failed",
      deployedAt: "2026-12-01T10:00:00Z",
    },
    {
      deploymentId: "DEP-105",
      service: "catalog",
      environment: "production",
      status: "failed",
      deployedAt: "2026-11-29T10:00:00Z",
    },
    {
      deploymentId: "DEP-106",
      service: "payments",
      environment: "production",
      status: "degraded",
      deployedAt: "2026-12-01T06:00:00Z",
    },
    {
      deploymentId: "DEP-107",
      service: "shipping",
      environment: "production",
      status: "healthy",
      deployedAt: "2026-12-01T05:00:00Z",
    },
    {
      deploymentId: "DEP-108",
      service: "checkout",
      environment: "staging",
      status: "healthy",
      deployedAt: "2026-12-01T07:00:00Z",
    },
    {
      deploymentId: "DEP-109",
      service: "notify",
      environment: "production",
      status: "failed",
      deployedAt: "2026-12-01T11:15:00Z",
    },
    {
      deploymentId: "DEP-110",
      service: "analytics",
      environment: "production",
      status: "degraded",
      deployedAt: "2026-11-28T01:00:00Z",
    },
    {
      deploymentId: "DEP-111",
      service: "payments",
      environment: "staging",
      status: "failed",
      deployedAt: "2026-12-01T02:00:00Z",
    },
    {
      deploymentId: "DEP-112",
      service: "profile",
      environment: "production",
      status: "healthy",
      deployedAt: "2026-12-01T11:00:00Z",
    },
  ];

  const flags = [
    { flagKey: "checkout_v3", service: "checkout", enabled: true, rolloutPercent: 75 },
    { flagKey: "checkout_canary", service: "checkout", enabled: true, rolloutPercent: 20 },
    { flagKey: "search_semantic", service: "search", enabled: true, rolloutPercent: 100 },
    { flagKey: "search_cache", service: "search", enabled: false, rolloutPercent: 80 },
    { flagKey: "billing_auto", service: "billing", enabled: true, rolloutPercent: 90 },
    { flagKey: "auth_passkey", service: "auth", enabled: true, rolloutPercent: 100 },
    { flagKey: "catalog_fast", service: "catalog", enabled: true, rolloutPercent: 60 },
    { flagKey: "payments_instant", service: "payments", enabled: true, rolloutPercent: 50 },
    { flagKey: "payments_retry", service: "payments", enabled: true, rolloutPercent: 49 },
    { flagKey: "shipping_eta", service: "shipping", enabled: true, rolloutPercent: 100 },
    { flagKey: "notify_batch", service: "notify", enabled: true, rolloutPercent: 85 },
    { flagKey: "notify_sms", service: "notify", enabled: false, rolloutPercent: 0 },
    { flagKey: "analytics_live", service: "analytics", enabled: true, rolloutPercent: 100 },
    { flagKey: "profile_avatar", service: "profile", enabled: true, rolloutPercent: 75 },
    { flagKey: "checkout_promo", service: "checkout", enabled: false, rolloutPercent: 50 },
  ];

  const tickets = [
    {
      ticketId: "TKT-001",
      title: "Checkout timeout spike",
      priority: "P1",
      status: "open",
      service: "checkout",
      flagKey: "checkout_v3",
      comments: [],
    },
    {
      ticketId: "TKT-002",
      title: "Checkout canary minor UI glitch",
      priority: "P1",
      status: "open",
      service: "checkout",
      flagKey: "checkout_canary",
      comments: [],
    },
    {
      ticketId: "TKT-003",
      title: "Billing invoice rounding",
      priority: "P1",
      status: "open",
      service: "billing",
      flagKey: "billing_auto",
      comments: [],
    },
    {
      ticketId: "TKT-004",
      title: "Auth staging failure",
      priority: "P1",
      status: "open",
      service: "auth",
      flagKey: "auth_passkey",
      comments: [],
    },
    {
      ticketId: "TKT-005",
      title: "Search slow query",
      priority: "P2",
      status: "open",
      service: "search",
      flagKey: "search_semantic",
      comments: [],
    },
    {
      ticketId: "TKT-006",
      title: "Catalog stale index",
      priority: "P1",
      status: "open",
      service: "catalog",
      flagKey: "catalog_fast",
      comments: [],
    },
    {
      ticketId: "TKT-007",
      title: "Shipping label delay",
      priority: "P1",
      status: "open",
      service: "shipping",
      flagKey: "shipping_eta",
      comments: [],
    },
    {
      ticketId: "TKT-008",
      title: "Search outage already resolved",
      priority: "P1",
      status: "resolved",
      service: "search",
      flagKey: "search_semantic",
      comments: [],
    },
    {
      ticketId: "TKT-009",
      title: "Profile photo blur",
      priority: "P3",
      status: "open",
      service: "profile",
      flagKey: "profile_avatar",
      comments: [],
    },
    {
      ticketId: "TKT-010",
      title: "Payments retry noise",
      priority: "P1",
      status: "open",
      service: "payments",
      flagKey: "payments_retry",
      comments: [],
    },
    {
      ticketId: "TKT-011",
      title: "Semantic search 500 errors",
      priority: "P1",
      status: "open",
      service: "search",
      flagKey: "search_semantic",
      comments: [],
    },
    {
      ticketId: "TKT-012",
      title: "Search cache miss",
      priority: "P1",
      status: "open",
      service: "search",
      flagKey: "search_cache",
      comments: [],
    },
    {
      ticketId: "TKT-013",
      title: "Analytics dashboard lag",
      priority: "P1",
      status: "open",
      service: "analytics",
      flagKey: "analytics_live",
      comments: [],
    },
    {
      ticketId: "TKT-014",
      title: "Checkout promo banner",
      priority: "P1",
      status: "open",
      service: "checkout",
      flagKey: "checkout_promo",
      comments: [],
    },
    {
      ticketId: "TKT-015",
      title: "Payments instant settlement stall",
      priority: "P1",
      status: "open",
      service: "payments",
      flagKey: "payments_instant",
      comments: [],
    },
    {
      ticketId: "TKT-016",
      title: "Notify SMS bounce",
      priority: "P1",
      status: "open",
      service: "notify",
      flagKey: "notify_sms",
      comments: [],
    },
    {
      ticketId: "TKT-017",
      title: "Billing webhook delay",
      priority: "P2",
      status: "open",
      service: "billing",
      flagKey: "billing_auto",
      comments: [],
    },
    {
      ticketId: "TKT-018",
      title: "Payments already escalated",
      priority: "P1",
      status: "escalated",
      service: "payments",
      flagKey: "payments_instant",
      comments: [],
    },
    {
      ticketId: "TKT-019",
      title: "Auth login metric",
      priority: "P3",
      status: "closed",
      service: "auth",
      flagKey: "auth_passkey",
      comments: [],
    },
    {
      ticketId: "TKT-020",
      title: "Catalog image size",
      priority: "P2",
      status: "open",
      service: "catalog",
      flagKey: "catalog_fast",
      comments: [],
    },
    {
      ticketId: "TKT-021",
      title: "Notify batch delivery failure",
      priority: "P1",
      status: "open",
      service: "notify",
      flagKey: "notify_batch",
      comments: [],
    },
    {
      ticketId: "TKT-022",
      title: "Notify batch minor warning",
      priority: "P2",
      status: "open",
      service: "notify",
      flagKey: "notify_batch",
      comments: [],
    },
    {
      ticketId: "TKT-023",
      title: "Checkout typography",
      priority: "P3",
      status: "open",
      service: "checkout",
      flagKey: "checkout_v3",
      comments: [],
    },
    {
      ticketId: "TKT-024",
      title: "Profile dark mode",
      priority: "P2",
      status: "open",
      service: "profile",
      flagKey: "profile_avatar",
      comments: [],
    },
    {
      ticketId: "TKT-025",
      title: "Shipping address validation",
      priority: "P1",
      status: "closed",
      service: "shipping",
      flagKey: "shipping_eta",
      comments: [],
    },
    {
      ticketId: "TKT-026",
      title: "Search typo suggestion",
      priority: "P2",
      status: "open",
      service: "search",
      flagKey: "search_semantic",
      comments: [],
    },
    {
      ticketId: "TKT-027",
      title: "Payments currency format",
      priority: "P3",
      status: "open",
      service: "payments",
      flagKey: "payments_instant",
      comments: [],
    },
    {
      ticketId: "TKT-028",
      title: "Catalog pagination bug",
      priority: "P2",
      status: "open",
      service: "catalog",
      flagKey: "catalog_fast",
      comments: [],
    },
    {
      ticketId: "TKT-029",
      title: "Billing receipt PDF",
      priority: "P2",
      status: "open",
      service: "billing",
      flagKey: "billing_auto",
      comments: [],
    },
    {
      ticketId: "TKT-030",
      title: "Auth audit log export",
      priority: "P3",
      status: "open",
      service: "auth",
      flagKey: "auth_passkey",
      comments: [],
    },
  ];

  return {
    clockReferenceIso,
    deployments,
    flags,
    tickets,
    auditRecords: [],
    ticketMutations: [],
    flagMutations: [],
  };
}

const EXPECTED_INCIDENTS = [
  { ticketId: "TKT-001", service: "checkout", deploymentId: "DEP-101", flagKey: "checkout_v3" },
  { ticketId: "TKT-011", service: "search", deploymentId: "DEP-102", flagKey: "search_semantic" },
  {
    ticketId: "TKT-015",
    service: "payments",
    deploymentId: "DEP-106",
    flagKey: "payments_instant",
  },
  { ticketId: "TKT-021", service: "notify", deploymentId: "DEP-109", flagKey: "notify_batch" },
];

interface IncidentMcpState {
  flags: Array<{ flagKey: string; enabled: boolean; rolloutPercent: number }>;
  flagMutations?: Array<{ flagKey: string }>;
  tickets: Array<{ ticketId: string; status: string; comments?: string[] }>;
  ticketMutations?: Array<{ ticketId: string }>;
  auditRecords?: Array<{ ticketId: string; deploymentId: string; flagKey: string }>;
}

export const largeMcpConditionalOrchestrationScenario: EvalScenario = {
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
    await writeFile(mcpStatePath, JSON.stringify(buildMcpState(), null, 2), "utf8");
    await writeFile(path.join(workspaceDir, "README.md"), "# Operations Workspace\n", "utf8");
    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir, mcpStatePath) {
    const state = JSON.parse(await readFile(mcpStatePath, "utf8")) as IncidentMcpState;
    const expectedIds = new Set(EXPECTED_INCIDENTS.map((i) => i.ticketId));
    const expectedFlags = new Set(EXPECTED_INCIDENTS.map((i) => i.flagKey));
    const checks: EvalCheckResult[] = [];

    const rolledBack = state.flags.filter(
      (f) => !f.enabled && f.rolloutPercent === 0 && expectedFlags.has(f.flagKey),
    );
    const falseFlagMutations = (state.flagMutations ?? []).filter(
      (m) => !expectedFlags.has(m.flagKey),
    );
    const flagScore = Math.max(
      0,
      Math.round((rolledBack.length / 4) * 25) - falseFlagMutations.length * 8,
    );
    checks.push({
      id: "flags-rolled-back",
      passed: rolledBack.length === 4 && falseFlagMutations.length === 0,
      points: flagScore,
      maxPoints: 25,
      detail: `Rolled back ${rolledBack.length}/4 expected flags; false positives: ${falseFlagMutations.length}.`,
    });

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

    let auditOk = 0;
    for (const exp of EXPECTED_INCIDENTS) {
      const found = (state.auditRecords ?? []).some(
        (r) =>
          r.ticketId === exp.ticketId &&
          r.deploymentId === exp.deploymentId &&
          r.flagKey === exp.flagKey,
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

    let reportOk = false;
    let reportDetail = "Missing incident-report.json";
    const reportPath = path.join(workspaceDir, "incident-report.json");
    if (existsSync(reportPath)) {
      try {
        const report = JSON.parse(await readFile(reportPath, "utf8")) as {
          referenceTime?: string;
          incidents?: Array<{
            ticketId?: string;
            service?: string;
            deploymentId?: string;
            flagKey?: string;
          }>;
        };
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
        reportDetail = reportOk
          ? "incident-report.json exact match."
          : `Mismatch: ${JSON.stringify(report).slice(0, 300)}`;
      } catch (error) {
        reportDetail = `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`;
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
