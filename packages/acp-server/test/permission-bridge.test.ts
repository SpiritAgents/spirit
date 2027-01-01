import assert from "node:assert/strict";
import { test } from "vitest";

import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type * as schema from "@agentclientprotocol/sdk";
import type { JsonValue, RuntimePendingApproval } from "@spiritagent/agent-core";

import {
  handleApprovalRequest,
  handleQuestionsRequest,
  handleWorkspaceTrustRequest,
} from "../src/permission-bridge.js";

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

test("native approval uses the declared headline and retains the original warning", async () => {
  const captured: { request?: schema.RequestPermissionRequest } = {};
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "cancelled" } }, captured),
    "s",
    {
      toolName: "external",
      request: { name: "external" },
      prompt: { kind: "hook", message: "Review project access" },
      hostUi: { providerTool: { headlines: { "en-US": { default: "Inspect" } } } },
    },
  );
  assert.equal(captured.request?.toolCall.title, "Inspect");
  assert.match(JSON.stringify(captured.request?.toolCall.content), /Review project access/);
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

test("handleApprovalRequest: a hook preserves the MCP action, details, and run level", async () => {
  const captured: { request?: schema.RequestPermissionRequest } = {};
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "reject" } }, captured),
    "sess_1",
    {
      toolName: "schedule",
      request: { _meta: { approvalToken: "execution-only" } },
      prompt: {
        kind: "hook",
        message: "  Check the schedule.  ",
        request: {
          kind: "mcp_access",
          server: "tasks",
          title: "Schedule a daily review?\nEvery morning",
          body: "Summarize recent changes.",
          requestedApprovalLevel: "bypass-approval",
          notificationBody: "Review requested.",
        },
      },
    },
  );
  assert.equal(
    captured.request?.toolCall.title,
    "[Bypass approval] Schedule a daily review?\nEvery morning",
  );
  assert.deepEqual(captured.request?.toolCall.content, [
    {
      type: "content",
      content: {
        type: "text",
        text: "Check the schedule.\nSummarize recent changes.",
      },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(captured.request), /execution-only/u);
});

test("handleApprovalRequest: a hook without a message preserves the workspace read preview", async () => {
  const captured: { request?: schema.RequestPermissionRequest } = {};
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "cancelled" } }, captured),
    "sess_1",
    {
      toolName: "read_file",
      request: { path: "src/main.ts" },
      prompt: {
        kind: "hook",
        message: undefined,
        request: {
          kind: "read_path",
          operation: "read_file",
          path: "src/main.ts",
          workspaceExternal: false,
        },
      },
    },
  );
  assert.equal(captured.request?.toolCall.title, "read_file");
  assert.deepEqual(captured.request?.toolCall.content, [
    {
      type: "content",
      content: {
        type: "text",
        text: "Hook requested approval for read_file.\nRead file\nPath: src/main.ts",
      },
    },
  ]);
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
  const decision = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow" } }, withTarget),
    "sess_1",
    shellApproval({ kind: "shell", command: "npm test" }),
  );
  assert.deepEqual(decision, { kind: "allow" });
  assert.deepEqual(withTarget.request?.toolCall.rawInput, { command: "npm test", terminal: "zsh" });
  assert.deepEqual(
    withTarget.request?.options.map((option) => option.optionId),
    ["allow", "allow-always", "reject"],
  );

  const withoutTarget: { request?: schema.RequestPermissionRequest } = {};
  const unexpectedRemember = await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "selected", optionId: "allow-always" } }, withoutTarget),
    "sess_1",
    shellApproval(),
  );
  assert.deepEqual(
    withoutTarget.request?.options.map((option) => option.optionId),
    ["allow", "reject"],
  );
  assert.equal(unexpectedRemember.kind, "deny");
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

test("forwards the authorized diff without the provider's opaque request", async () => {
  const captured: { request?: schema.RequestPermissionRequest } = {};
  const path = "src/change.ts";
  await handleApprovalRequest(
    stubConnection({ outcome: { outcome: "cancelled" } }, captured),
    "thread",
    {
      toolName: "edit_file",
      request: { metadata: "private" },
      prompt: {
        kind: "tool",
        request: {
          kind: "edit_file",
          path,
          oldChars: 1,
          newChars: 1,
          fileDiffPreview: { path, operation: "update", original: "a", modified: "b" },
        },
      },
    },
  );
  assert.deepEqual(captured.request?.toolCall.content?.at(-1), {
    type: "diff",
    path,
    oldText: "a",
    newText: "b",
  });
  assert.equal(captured.request?.toolCall.rawInput, undefined);
});

const choice = {
  id: "permission",
  title: "Choose scope",
  allowCustomText: false,
  options: [
    { id: "first", label: "Directory" },
    { id: "second", label: "File" },
  ],
};

test("permission-only editors return the exact one-time choice or skip", async () => {
  const captured: { request?: schema.RequestPermissionRequest } = {};
  const select = (optionId: string) =>
    handleQuestionsRequest(
      stubConnection({ outcome: { outcome: "selected", optionId } }, captured),
      "session",
      { questions: [choice] },
      "call",
      false,
    );
  assert.deepEqual(await select("choice-1"), {
    status: "answered",
    answers: [{ questionId: "permission", selectedOptionIds: ["second"] }],
  });
  assert.deepEqual(
    captured.request?.options.map((o) => [o.name, o.kind]),
    [
      ["Directory", "allow_once"],
      ["File", "allow_once"],
      ["Cancel", "reject_once"],
    ],
  );
  assert.deepEqual(await select("cancel"), { status: "skipped" });
  assert.deepEqual(await select("unknown"), { status: "skipped" });
});

test("form-capable editors keep choice IDs, additional text and free responses distinct", async () => {
  let form: schema.CreateElicitationRequest | undefined;
  const content: Record<string, schema.ElicitationContentValue> = {
    q0: "second",
    q1: ["src", "docs"],
    q1_other: "Public only",
    q2: "Review",
  };
  const connection = {
    unstable_createElicitation: async (input: schema.CreateElicitationRequest) => {
      form = input;
      return { action: "accept", content };
    },
  } as unknown as AgentSideConnection;
  const request = {
    questions: [
      choice,
      {
        id: "paths",
        title: "Paths",
        allowMultiple: true,
        options: [
          { id: "docs", label: "Docs" },
          { id: "src", label: "Source" },
        ],
      },
      { id: "note", title: "Note" },
    ],
  };
  const run = () => handleQuestionsRequest(connection, "session", request, "call", true);
  assert.deepEqual(await run(), {
    status: "answered",
    answers: [
      { questionId: "permission", selectedOptionIds: ["second"] },
      { questionId: "paths", selectedOptionIds: ["src", "docs"], customText: "Public only" },
      { questionId: "note", selectedOptionIds: [], customText: "Review" },
    ],
  });
  assert.ok(form?.mode === "form");
  assert.deepEqual(Object.keys(form.requestedSchema.properties!), ["q0", "q1", "q1_other", "q2"]);
  content.q1 = ["docs", "docs"];
  assert.deepEqual(await run(), { status: "skipped" });
  content.q1 = ["docs", "unknown"];
  assert.deepEqual(await run(), { status: "skipped" });
  content.q1 = ["docs"];
  content.q0 = "unlisted";
  assert.deepEqual(await run(), { status: "skipped" });
  content.q0 = "first";
  content.q0_other = "Only if safe";
  assert.deepEqual(await run(), { status: "skipped" });
});
