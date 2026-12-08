import assert from "node:assert/strict";
import { test } from "vitest";

import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type * as schema from "@agentclientprotocol/sdk";
import type { JsonValue, RuntimePendingApproval } from "@spiritagent/agent-core";

import { handleApprovalRequest, handleWorkspaceTrustRequest } from "../src/permission-bridge.js";

// --- handleApprovalRequest ---

function stubConnection(
  response: schema.RequestPermissionResponse,
  captured?: { request?: schema.RequestPermissionRequest },
): AgentSideConnection {
  return {
    requestPermission: async (request: schema.RequestPermissionRequest) => {
      if (captured) {
        captured.request = request;
      }
      return response;
    },
  } as unknown as AgentSideConnection;
}

function shellApproval(
  rememberTarget?: RuntimePendingApproval<JsonValue>["rememberTarget"],
): RuntimePendingApproval<JsonValue> {
  return {
    prompt: {
      kind: "tool",
      request: { kind: "shell", command: "npm test", reason: "Run `npm test`?", terminal: "zsh" },
    },
    request: {},
    toolName: "shell",
    ...(rememberTarget !== undefined ? { rememberTarget } : {}),
  };
}

test("handleApprovalRequest: allow maps to a plain allow decision", async () => {
  const decision = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow" } }),
    "sess_1",
    shellApproval({ kind: "shell", command: "npm test" }),
  );
  assert.deepEqual(decision, { kind: "allow" });
});

test("handleApprovalRequest: allow-always remembers for the session only", async () => {
  const decision = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow-always" } }),
    "sess_1",
    shellApproval({ kind: "shell", command: "npm test" }),
  );
  // ACP has no third allow-kind option, so config persistence is not exposed.
  assert.deepEqual(decision, { kind: "allow", remember: "session" });
});

test("handleApprovalRequest: reject and cancelled map to deny", async () => {
  const rejected = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "reject" } }),
    "sess_1",
    shellApproval(),
  );
  assert.equal(rejected.kind, "deny");

  const cancelled = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "cancelled" } }),
    "sess_1",
    shellApproval(),
  );
  assert.equal(cancelled.kind, "deny");
});

test("handleApprovalRequest: allow-always option requires a remember target", async () => {
  const withTarget: { request?: schema.RequestPermissionRequest } = {};
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow" } }, withTarget),
    "sess_1",
    shellApproval({ kind: "shell", command: "npm test" }),
  );
  assert.deepEqual(
    withTarget.request?.options.map((option) => option.optionId),
    ["allow", "allow-always", "reject"],
  );

  const withoutTarget: { request?: schema.RequestPermissionRequest } = {};
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow" } }, withoutTarget),
    "sess_1",
    shellApproval(),
  );
  assert.deepEqual(
    withoutTarget.request?.options.map((option) => option.optionId),
    ["allow", "reject"],
  );
});

test("handleWorkspaceTrustRequest: maps allow, allow-always, reject, and cancelled", async () => {
  const payload = {
    workspaceRoot: "/tmp/ws",
    contentHash: "abc123",
    hashChanged: false,
    hooks: [
      { event: "SessionStart", command: "echo hi", resolvedPath: "/tmp/ws/.spirit/hooks.json" },
    ],
  };

  const allowOnce = await handleWorkspaceTrustRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow" } }),
    "sess_1",
    payload,
  );
  assert.equal(allowOnce, "allowOnce");

  const alwaysTrust = await handleWorkspaceTrustRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow-always" } }),
    "sess_1",
    payload,
  );
  assert.equal(alwaysTrust, "alwaysTrust");

  const deny = await handleWorkspaceTrustRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "reject" } }),
    "sess_1",
    payload,
  );
  assert.equal(deny, "deny");

  const cancelled = await handleWorkspaceTrustRequest(
    stubConnection({ outcome: { outcome: "cancelled" } }),
    "sess_1",
    payload,
  );
  assert.equal(cancelled, "deny");
});
