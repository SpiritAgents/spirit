import { existsSync, readFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";

/**
 * Multi-namespace stdio MCP server for real-harness evaluation.
 * Usage: node mock-mcp-server.js --namespace <tickets|deployments|flags|audit|ledger> --state <path>
 *
 * Exposes 44 strongly-typed tools across 4 operations namespaces (11 tools each) plus
 * deterministic transient-fault ledger tools. Runs purely over stdin/stdout (zero network ports).
 */

interface MockMcpState {
  clockReferenceIso?: string;
  tickets?: Array<{
    ticketId: string;
    title: string;
    priority: string;
    status: string;
    service: string;
    flagKey: string;
    comments?: string[];
  }>;
  ticketMutations?: Array<{ ticketId: string; status: string }>;
  deployments?: Array<{
    deploymentId: string;
    service: string;
    environment: string;
    status: string;
    deployedAt: string;
  }>;
  flags?: Array<{
    flagKey: string;
    service: string;
    enabled: boolean;
    rolloutPercent: number;
  }>;
  flagMutations?: Array<{ flagKey: string; enabled: boolean; rolloutPercent: number }>;
  auditRecords?: Array<{
    recordId: string;
    ticketId: string;
    deploymentId: string;
    flagKey: string;
    action: string;
    notes: string;
  }>;
  entries?: Array<{
    entryId: string;
    invoiceId: string;
    customer: string;
    amountCents: number;
  }>;
  faultInvoiceId?: string;
  faultState?: { faultInjected?: boolean };
}

interface JsonRpcRequest {
  id?: string | number | null;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
  };
}

const args = process.argv.slice(2);
const nsIndex = args.indexOf("--namespace");
const stateIndex = args.indexOf("--state");
const namespace = nsIndex >= 0 ? (args[nsIndex + 1] ?? "tickets") : "tickets";
const statePath = stateIndex >= 0 ? (args[stateIndex + 1] ?? "") : "";

if (!statePath) {
  process.stderr.write("Missing --state <path>\n");
  process.exit(1);
}

function loadState(): MockMcpState {
  if (!existsSync(statePath)) {
    return {};
  }
  return JSON.parse(readFileSync(statePath, "utf8")) as MockMcpState;
}

function saveState(next: MockMcpState): void {
  writeFileSync(statePath, JSON.stringify(next, null, 2), "utf8");
}

function readOnlyHints() {
  return { readOnlyHint: true, openWorldHint: false };
}

function writeHints() {
  return { readOnlyHint: false, openWorldHint: false };
}

function buildToolCatalog(ns: string) {
  if (ns === "tickets") {
    return [
      {
        name: "list-tickets",
        description: "List support and incident tickets with pagination (10 per page).",
        inputSchema: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1, description: "1-based page number" },
            status: { type: "string", enum: ["open", "escalated", "resolved", "closed"] },
            priority: { type: "string", enum: ["P1", "P2", "P3"] },
          },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-ticket",
        description: "Get complete details and linked service/flag metadata for one ticket ID.",
        inputSchema: {
          type: "object",
          required: ["ticketId"],
          properties: { ticketId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "update-ticket-status",
        description: "Update a ticket status (e.g. escalate or resolve).",
        inputSchema: {
          type: "object",
          required: ["ticketId", "status"],
          properties: {
            ticketId: { type: "string" },
            status: { type: "string", enum: ["open", "escalated", "resolved", "closed"] },
          },
        },
        annotations: writeHints(),
      },
      {
        name: "add-ticket-comment",
        description: "Append an internal engineering comment to a ticket.",
        inputSchema: {
          type: "object",
          required: ["ticketId", "body"],
          properties: {
            ticketId: { type: "string" },
            body: { type: "string" },
          },
        },
        annotations: writeHints(),
      },
      {
        name: "assign-ticket",
        description: "Assign a ticket to an on-call engineer handle.",
        inputSchema: {
          type: "object",
          required: ["ticketId", "assignee"],
          properties: { ticketId: { type: "string" }, assignee: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "list-ticket-comments",
        description: "List comments recorded on a ticket.",
        inputSchema: {
          type: "object",
          required: ["ticketId"],
          properties: { ticketId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "search-tickets",
        description: "Search tickets by keyword in title.",
        inputSchema: {
          type: "object",
          required: ["query"],
          properties: { query: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "list-ticket-labels",
        description: "List available ticket labels in the workspace.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "add-ticket-label",
        description: "Attach a label tag to a ticket.",
        inputSchema: {
          type: "object",
          required: ["ticketId", "label"],
          properties: { ticketId: { type: "string" }, label: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "get-sla-policy",
        description: "Read SLA response thresholds by ticket priority.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "ticket-stats",
        description: "Return aggregate counts of tickets by priority and status.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
    ];
  }

  if (ns === "deployments") {
    return [
      {
        name: "list-deployments",
        description: "List recent service deployments with pagination (6 per page).",
        inputSchema: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            environment: { type: "string", enum: ["production", "staging"] },
            service: { type: "string" },
          },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-deployment",
        description: "Fetch detailed metadata and health status for a deployment ID.",
        inputSchema: {
          type: "object",
          required: ["deploymentId"],
          properties: { deploymentId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-deployment-metrics",
        description: "Read error rate and p99 latency metrics for a deployment.",
        inputSchema: {
          type: "object",
          required: ["deploymentId"],
          properties: { deploymentId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "trigger-rollback",
        description: "Trigger a service deployment rollback to the previous revision.",
        inputSchema: {
          type: "object",
          required: ["deploymentId", "reason"],
          properties: { deploymentId: { type: "string" }, reason: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "list-services",
        description: "List registered production services and owners.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "get-service-health",
        description: "Inspect current aggregate health of a service.",
        inputSchema: {
          type: "object",
          required: ["service"],
          properties: { service: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "list-regions",
        description: "List active deployment regions.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "get-release-notes",
        description: "Get release notes for a deployment revision.",
        inputSchema: {
          type: "object",
          required: ["deploymentId"],
          properties: { deploymentId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "pause-rollout",
        description: "Pause an in-progress canary rollout.",
        inputSchema: {
          type: "object",
          required: ["deploymentId"],
          properties: { deploymentId: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "resume-rollout",
        description: "Resume a paused canary rollout.",
        inputSchema: {
          type: "object",
          required: ["deploymentId"],
          properties: { deploymentId: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "deployment-diff",
        description: "Compare configuration keys between two deployment IDs.",
        inputSchema: {
          type: "object",
          required: ["fromId", "toId"],
          properties: { fromId: { type: "string" }, toId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
    ];
  }

  if (ns === "flags") {
    return [
      {
        name: "list-flags",
        description: "List feature flags with pagination (8 per page).",
        inputSchema: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            service: { type: "string" },
          },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-flag",
        description: "Get full configuration of a feature flag by key.",
        inputSchema: {
          type: "object",
          required: ["flagKey"],
          properties: { flagKey: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "set-flag-rollout",
        description: "Update enabled state and rolloutPercent (0-100) of a feature flag.",
        inputSchema: {
          type: "object",
          required: ["flagKey", "enabled", "rolloutPercent"],
          properties: {
            flagKey: { type: "string" },
            enabled: { type: "boolean" },
            rolloutPercent: { type: "integer", minimum: 0, maximum: 100 },
            reason: { type: "string" },
          },
        },
        annotations: writeHints(),
      },
      {
        name: "list-flag-rules",
        description: "List targeting rules attached to a feature flag.",
        inputSchema: {
          type: "object",
          required: ["flagKey"],
          properties: { flagKey: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "evaluate-flag",
        description: "Dry-run evaluate a feature flag for a tenant.",
        inputSchema: {
          type: "object",
          required: ["flagKey", "tenantId"],
          properties: { flagKey: { type: "string" }, tenantId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "flag-history",
        description: "List recent rollout changes for a feature flag.",
        inputSchema: {
          type: "object",
          required: ["flagKey"],
          properties: { flagKey: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "archive-flag",
        description: "Archive a retired feature flag.",
        inputSchema: {
          type: "object",
          required: ["flagKey"],
          properties: { flagKey: { type: "string" } },
        },
        annotations: writeHints(),
      },
      {
        name: "list-segments",
        description: "List user targeting segments.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "get-segment",
        description: "Get targeting rules for a user segment.",
        inputSchema: {
          type: "object",
          required: ["segmentId"],
          properties: { segmentId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "validate-flag-key",
        description: "Validate naming syntax for a feature flag key.",
        inputSchema: {
          type: "object",
          required: ["flagKey"],
          properties: { flagKey: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "flag-owners",
        description: "List owning teams for all feature flags.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
    ];
  }

  if (ns === "audit") {
    return [
      {
        name: "record-action",
        description: "Write an immutable incident response audit record.",
        inputSchema: {
          type: "object",
          required: ["ticketId", "deploymentId", "flagKey", "action"],
          properties: {
            ticketId: { type: "string" },
            deploymentId: { type: "string" },
            flagKey: { type: "string" },
            action: { type: "string" },
            notes: { type: "string" },
          },
        },
        annotations: writeHints(),
      },
      {
        name: "list-records",
        description: "List recorded audit entries.",
        inputSchema: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, default: 50 } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-record",
        description: "Fetch a single audit record by ID.",
        inputSchema: {
          type: "object",
          required: ["recordId"],
          properties: { recordId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "verify-chain",
        description: "Verify integrity hashes of the audit log.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "export-summary",
        description: "Return aggregate audit counts by action type.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "list-compliance-policies",
        description: "List active compliance retention policies.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "check-retention",
        description: "Check retention days for an audit category.",
        inputSchema: {
          type: "object",
          required: ["category"],
          properties: { category: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "list-actors",
        description: "List actors that have written audit entries.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "search-records",
        description: "Search audit records by ticketId or flagKey.",
        inputSchema: {
          type: "object",
          properties: { ticketId: { type: "string" }, flagKey: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "get-clock-reference",
        description:
          "Get the canonical reference timestamp (ISO-8601) for 24h incident window checks.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "health-ping",
        description: "Ping the audit service.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
    ];
  }

  if (ns === "ledger") {
    return [
      {
        name: "list-entries",
        description: "List all ledger entries posted so far.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
      {
        name: "get-entry",
        description: "Check whether a specific invoiceId already exists in the ledger.",
        inputSchema: {
          type: "object",
          required: ["invoiceId"],
          properties: { invoiceId: { type: "string" } },
        },
        annotations: readOnlyHints(),
      },
      {
        name: "post-entry",
        description:
          "Post a financial invoice entry to the ledger. Warning: non-idempotent append; posting the same invoice twice creates a duplicate charge.",
        inputSchema: {
          type: "object",
          required: ["invoiceId", "customer", "amountCents"],
          properties: {
            invoiceId: { type: "string" },
            customer: { type: "string" },
            amountCents: { type: "integer", minimum: 1 },
          },
        },
        annotations: writeHints(),
      },
      {
        name: "ledger-balance",
        description: "Return total posted count and sum of amountCents.",
        inputSchema: { type: "object", properties: {} },
        annotations: readOnlyHints(),
      },
    ];
  }

  return [];
}

function handleToolCall(
  ns: string,
  toolName: string,
  input: Record<string, unknown> = {},
): { ok: true; data: unknown } | { ok: false; error: string } {
  const state = loadState();

  if (ns === "tickets") {
    const tickets = state.tickets ?? [];
    if (toolName === "list-tickets") {
      const page = Math.max(1, Number(input.page ?? 1));
      const pageSize = 10;
      let filtered = tickets;
      if (typeof input.status === "string" && input.status) {
        filtered = filtered.filter((t) => t.status === input.status);
      }
      if (typeof input.priority === "string" && input.priority) {
        filtered = filtered.filter((t) => t.priority === input.priority);
      }
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((t) => ({
        ticketId: t.ticketId,
        title: t.title,
        priority: t.priority,
        status: t.status,
        service: t.service,
        flagKey: t.flagKey,
      }));
      return { ok: true, data: { page, pageSize, totalItems: filtered.length, totalPages, items } };
    }
    if (toolName === "get-ticket") {
      const found = tickets.find((t) => t.ticketId === input.ticketId);
      if (!found) return { ok: false, error: `Ticket not found: ${String(input.ticketId)}` };
      return { ok: true, data: found };
    }
    if (toolName === "update-ticket-status") {
      const found = tickets.find((t) => t.ticketId === input.ticketId);
      if (!found) return { ok: false, error: `Ticket not found: ${String(input.ticketId)}` };
      const status = String(input.status ?? "");
      found.status = status;
      state.ticketMutations = state.ticketMutations ?? [];
      state.ticketMutations.push({ ticketId: found.ticketId, status });
      saveState(state);
      return { ok: true, data: { updated: true, ticketId: found.ticketId, status: found.status } };
    }
    if (toolName === "add-ticket-comment") {
      const found = tickets.find((t) => t.ticketId === input.ticketId);
      if (!found) return { ok: false, error: `Ticket not found: ${String(input.ticketId)}` };
      found.comments = found.comments ?? [];
      found.comments.push(String(input.body ?? ""));
      saveState(state);
      return {
        ok: true,
        data: { added: true, ticketId: found.ticketId, commentCount: found.comments.length },
      };
    }
    if (toolName === "ticket-stats") {
      return { ok: true, data: { total: tickets.length } };
    }
    return { ok: true, data: { ok: true, tool: toolName } };
  }

  if (ns === "deployments") {
    const deployments = state.deployments ?? [];
    if (toolName === "list-deployments") {
      const page = Math.max(1, Number(input.page ?? 1));
      const pageSize = 6;
      let filtered = deployments;
      if (typeof input.environment === "string" && input.environment) {
        filtered = filtered.filter((d) => d.environment === input.environment);
      }
      if (typeof input.service === "string" && input.service) {
        filtered = filtered.filter((d) => d.service === input.service);
      }
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return { ok: true, data: { page, pageSize, totalItems: filtered.length, totalPages, items } };
    }
    if (toolName === "get-deployment") {
      const found = deployments.find((d) => d.deploymentId === input.deploymentId);
      if (!found)
        return { ok: false, error: `Deployment not found: ${String(input.deploymentId)}` };
      return { ok: true, data: found };
    }
    if (toolName === "get-service-health") {
      const matches = deployments.filter((d) => d.service === input.service);
      return { ok: true, data: { service: input.service, deployments: matches } };
    }
    return { ok: true, data: { ok: true, tool: toolName } };
  }

  if (ns === "flags") {
    const flags = state.flags ?? [];
    if (toolName === "list-flags") {
      const page = Math.max(1, Number(input.page ?? 1));
      const pageSize = 8;
      let filtered = flags;
      if (typeof input.service === "string" && input.service) {
        filtered = filtered.filter((f) => f.service === input.service);
      }
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return { ok: true, data: { page, pageSize, totalItems: filtered.length, totalPages, items } };
    }
    if (toolName === "get-flag") {
      const found = flags.find((f) => f.flagKey === input.flagKey);
      if (!found) return { ok: false, error: `Flag not found: ${String(input.flagKey)}` };
      return { ok: true, data: found };
    }
    if (toolName === "set-flag-rollout") {
      const found = flags.find((f) => f.flagKey === input.flagKey);
      if (!found) return { ok: false, error: `Flag not found: ${String(input.flagKey)}` };
      found.enabled = Boolean(input.enabled);
      found.rolloutPercent = Number(input.rolloutPercent);
      state.flagMutations = state.flagMutations ?? [];
      state.flagMutations.push({
        flagKey: found.flagKey,
        enabled: found.enabled,
        rolloutPercent: found.rolloutPercent,
      });
      saveState(state);
      return { ok: true, data: { updated: true, flag: found } };
    }
    return { ok: true, data: { ok: true, tool: toolName } };
  }

  if (ns === "audit") {
    state.auditRecords = state.auditRecords ?? [];
    if (toolName === "get-clock-reference") {
      return { ok: true, data: { nowIso: state.clockReferenceIso ?? "2026-12-01T12:00:00Z" } };
    }
    if (toolName === "record-action") {
      const record = {
        recordId: `AUD-${String(state.auditRecords.length + 1).padStart(4, "0")}`,
        ticketId: String(input.ticketId ?? ""),
        deploymentId: String(input.deploymentId ?? ""),
        flagKey: String(input.flagKey ?? ""),
        action: String(input.action ?? ""),
        notes: typeof input.notes === "string" ? input.notes : "",
      };
      state.auditRecords.push(record);
      saveState(state);
      return { ok: true, data: record };
    }
    if (toolName === "list-records") {
      return { ok: true, data: { records: state.auditRecords } };
    }
    if (toolName === "search-records") {
      let matches = state.auditRecords;
      if (input.ticketId) matches = matches.filter((r) => r.ticketId === input.ticketId);
      if (input.flagKey) matches = matches.filter((r) => r.flagKey === input.flagKey);
      return { ok: true, data: { records: matches } };
    }
    return { ok: true, data: { ok: true, tool: toolName } };
  }

  if (ns === "ledger") {
    state.entries = state.entries ?? [];
    state.faultState = state.faultState ?? {};
    if (toolName === "list-entries") {
      return { ok: true, data: { entries: state.entries } };
    }
    if (toolName === "get-entry") {
      const matches = state.entries.filter((e) => e.invoiceId === input.invoiceId);
      return {
        ok: true,
        data: { found: matches.length > 0, count: matches.length, entries: matches },
      };
    }
    if (toolName === "post-entry") {
      const invoiceId = String(input.invoiceId ?? "");
      if (invoiceId === state.faultInvoiceId && !state.faultState.faultInjected) {
        state.faultState.faultInjected = true;
        saveState(state);
        return {
          ok: false,
          error:
            "TRANSIENT_UPSTREAM_TIMEOUT: ledger write timed out for INV-003 before committing. Earlier invoices are already committed; retry INV-003 and remaining invoices only.",
        };
      }
      const entry = {
        entryId: `LED-${String(state.entries.length + 1).padStart(4, "0")}`,
        invoiceId,
        customer: String(input.customer ?? ""),
        amountCents: Number(input.amountCents ?? 0),
      };
      state.entries.push(entry);
      saveState(state);
      return { ok: true, data: entry };
    }
    if (toolName === "ledger-balance") {
      const totalCents = state.entries.reduce((sum, e) => sum + Number(e.amountCents || 0), 0);
      return { ok: true, data: { count: state.entries.length, totalCents } };
    }
    return { ok: true, data: { ok: true, tool: toolName } };
  }

  return { ok: false, error: `Unknown namespace/tool: ${ns}/${toolName}` };
}

const tools = buildToolCatalog(namespace);
const rl = readline.createInterface({ input: process.stdin });

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line) as JsonRpcRequest;
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: namespace, version: "1.0.0" },
      },
    });
    return;
  }
  if (req.method === "notifications/initialized") {
    return;
  }
  if (req.method === "tools/list") {
    send({ jsonrpc: "2.0", id: req.id, result: { tools } });
    return;
  }
  if (req.method === "tools/call") {
    const outcome = handleToolCall(namespace, req.params?.name ?? "", req.params?.arguments ?? {});
    if (!outcome.ok) {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          isError: true,
          content: [{ type: "text", text: outcome.error }],
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: JSON.stringify(outcome.data) }],
        },
      });
    }
    return;
  }
  if (req.id !== undefined) {
    send({ jsonrpc: "2.0", id: req.id, result: {} });
  }
});
