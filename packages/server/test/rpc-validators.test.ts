import { describe, expect, it } from "vitest";

import {
  parseActiveSkill,
  parseActiveSkills,
  parseAddManualModelsRequest,
  parseApprovalDecision,
  parseArchiveAssistantAux,
  parseArchiveMessages,
  parseAskQuestionsResult,
  parseAutomationTriggerPollTargets,
  parseChatArchive,
  parseConnectProviderInstanceRequest,
  parseConversationMessageSnapshots,
  parseDisconnectProviderInstanceRequest,
  parseExtensionHostClientEvent,
  parseExtensionHostReplyParams,
  parseHostExtensionEvent,
  parseHostExtensionWebViewEvent,
  parsePendingWorkspaceFiles,
  parseSaveHookEntryRequest,
  parseUpdateConfigRequest,
  parseUpdateProviderInstanceRequest,
} from "../src/daemon/rpc-validators.js";
import { JsonRpcInvalidParamsError } from "../src/protocol/json-rpc.js";
import { extensionForAsset } from "../src/provider-runtime.js";

function expectInvalidParams(fn: () => unknown, pattern?: RegExp): void {
  try {
    fn();
    expect.unreachable("Expected JsonRpcInvalidParamsError");
  } catch (error) {
    expect(error).toBeInstanceOf(JsonRpcInvalidParamsError);
    if (pattern) {
      expect((error as Error).message).toMatch(pattern);
    }
  }
}

describe("extensionForAsset", () => {
  it("resolves known MIME types and ignores Object.prototype keys", () => {
    expect(extensionForAsset("image/png")).toBe(".png");
    expect(extensionForAsset("image/jpeg; charset=utf-8")).toBe(".jpg");
    expect(extensionForAsset("toString")).toBe(".bin");
    expect(extensionForAsset("constructor")).toBe(".bin");
    expect(extensionForAsset("valueOf")).toBe(".bin");
    expect(extensionForAsset("__proto__")).toBe(".bin");
    expect(extensionForAsset("toString", "sample.txt")).toBe(".txt");
    expect(typeof extensionForAsset("constructor")).toBe("string");
  });
});

describe("daemon RPC boundary validators", () => {
  it("validates explicitWorkspaceFiles elements", () => {
    const valid = parsePendingWorkspaceFiles([
      {
        kind: "text",
        path: "src/app.ts",
        totalBytes: 42,
        truncated: false,
        attachedAtUnixMs: 1000,
        content: "export const x = 1;",
      },
      { kind: "image", path: "logo.png", attachedAtUnixMs: 2000 },
    ]);
    expect(valid).toHaveLength(2);

    expectInvalidParams(() => parsePendingWorkspaceFiles("not-array"), /expected array/);
    expectInvalidParams(
      () => parsePendingWorkspaceFiles([{ kind: "text", path: "a.ts", attachedAtUnixMs: 1 }]),
      /totalBytes/,
    );
    expectInvalidParams(
      () =>
        parsePendingWorkspaceFiles([
          {
            kind: "text",
            path: "a.ts",
            totalBytes: -1,
            truncated: false,
            attachedAtUnixMs: 1,
            content: "",
          },
        ]),
      /totalBytes/,
    );
    expectInvalidParams(
      () => parsePendingWorkspaceFiles([{ kind: "unknown", path: "a.bin", attachedAtUnixMs: 1 }]),
      /kind/,
    );
  });

  it("validates active skills and resource arrays", () => {
    const validSkill = {
      id: "workspace:review",
      scope: "workspace",
      name: "review",
      description: "Code review",
      path: "/ws/.spirit/skills/review/SKILL.md",
      content: "# Review",
      truncated: false,
      resources: [{ kind: "reference", path: "guide.md" }],
      resourcesTruncated: false,
    };
    expect(parseActiveSkill(validSkill)).toEqual(validSkill);
    expect(parseActiveSkills([validSkill])).toHaveLength(1);

    expectInvalidParams(() => parseActiveSkills([null]), /expected object/);
    expectInvalidParams(() => parseActiveSkill({ ...validSkill, scope: "global" }), /scope/);
    expectInvalidParams(
      () => parseActiveSkill({ ...validSkill, resources: [{ kind: "reference" }] }),
      /resources\[0\]\.path/,
    );
  });

  it("validates approval decisions and ask-questions results", () => {
    expect(parseApprovalDecision({ kind: "allow", remember: "session" })).toEqual({
      kind: "allow",
      remember: "session",
    });
    expect(parseApprovalDecision({ kind: "deny", resultText: "blocked" })).toEqual({
      kind: "deny",
      resultText: "blocked",
    });
    expect(parseApprovalDecision({ kind: "guidance", userMessage: "use rg" })).toEqual({
      kind: "guidance",
      userMessage: "use rg",
    });
    expectInvalidParams(() => parseApprovalDecision({ kind: "allow", remember: "forever" }));
    expectInvalidParams(() => parseApprovalDecision({ kind: "guidance" }), /userMessage/);
    expectInvalidParams(() => parseApprovalDecision({ kind: "bogus" }), /kind/);

    expect(parseAskQuestionsResult({ status: "skipped" })).toEqual({ status: "skipped" });
    expect(
      parseAskQuestionsResult({
        status: "answered",
        answers: [{ questionId: "q1", selectedOptionIds: ["a"], customText: "extra" }],
      }),
    ).toEqual({
      status: "answered",
      answers: [{ questionId: "q1", selectedOptionIds: ["a"], customText: "extra" }],
    });
    expect(parseAskQuestionsResult({ status: "answered" })).toEqual({
      status: "answered",
      answers: [],
    });
    expect(
      parseAskQuestionsResult({
        status: "answered",
        answers: [{ questionId: "q1", customText: "custom only" }],
      }),
    ).toEqual({
      status: "answered",
      answers: [{ questionId: "q1", selectedOptionIds: [], customText: "custom only" }],
    });
    expectInvalidParams(
      () => parseAskQuestionsResult({ status: "answered", answers: "bad" }),
      /answers/,
    );
    expectInvalidParams(
      () =>
        parseAskQuestionsResult({
          status: "answered",
          answers: [{ questionId: "q1", selectedOptionIds: [123] }],
        }),
      /selectedOptionIds/,
    );
  });

  it("validates chat archives (including legacy omitted optional fields) and desktop snapshots", () => {
    // Legacy archive omitting messages and assistantAux defaults them to []
    const legacy = parseChatArchive({
      llmHistory: [{ role: "user", content: "hello" }],
    });
    expect(legacy.messages).toEqual([]);
    expect(legacy.assistantAux).toEqual([]);
    expect(legacy.llmHistory).toEqual([
      { role: "user", content: [{ type: "text", text: "hello" }] },
    ]);

    // Corrupt archives are rejected cleanly
    expectInvalidParams(() => parseChatArchive(null), /missing archive/);
    expectInvalidParams(() => parseChatArchive({}), /missing archive/);
    expectInvalidParams(
      () => parseChatArchive({ llmHistory: [{ role: "invalid", content: "x" }] }),
      /role/,
    );
    expectInvalidParams(
      () => parseChatArchive({ llmHistory: [{ role: "user", content: [{ type: "unknown" }] }] }),
      /content\[0\]\.type/,
    );
    expectInvalidParams(
      () => parseChatArchive({ llmHistory: [], desktopMessageTimeline: "not-array" }),
      /desktop timeline/,
    );
    expectInvalidParams(() => parseArchiveMessages("not-array"), /expected array/);
    expectInvalidParams(() => parseArchiveAssistantAux([{ messageIndex: "zero" }]), /messageIndex/);

    // Rust CLI emits null for unset optional archive fields and optional terminalEventId
    const rustArchive = parseChatArchive({
      llmHistory: [],
      assistantAux: [{ messageIndex: 0, thinking: null, compaction: null, finishTaskNotice: null }],
      subagentSessions: [
        {
          summary: {
            sessionId: "sub-1",
            parentToolCallId: "tc-1",
            title: "Subagent",
            status: "running",
            startedAtUnixMs: 1000,
            updatedAtUnixMs: 2000,
            completedAtUnixMs: null,
            latestMessage: null,
            finalOutput: null,
            error: null,
            worktreePath: null,
            worktreeBranch: null,
          },
          llmHistory: [],
        },
      ],
      backgroundTaskNotifications: [
        {
          task: {
            version: 1,
            id: "task-1",
            runtimeId: "rt-1",
            toolCallId: "tc-2",
            kind: "execute",
            input: "echo hi",
            argumentsJson: "{}",
            owner: { id: "owner-1", pid: 42 },
            ownerSessionId: "sess-1",
            status: "completed",
            background: true,
            outputPath: "/tmp/out",
            startedAtUnixMs: 1000,
            updatedAtUnixMs: 2000,
            elapsedMs: 1000,
          },
          content: "done",
          restored: false,
        },
      ],
    });
    expect(rustArchive.assistantAux).toEqual([{ messageIndex: 0 }]);
    expect(rustArchive.subagentSessions?.[0]?.summary).toEqual({
      sessionId: "sub-1",
      parentToolCallId: "tc-1",
      title: "Subagent",
      status: "running",
      startedAtUnixMs: 1000,
      updatedAtUnixMs: 2000,
    });
    expect(rustArchive.backgroundTaskNotifications?.[0]?.task.terminalEventId).toBeUndefined();

    // Forbidden prototype keys in nestedAgentsSeen are rejected
    expectInvalidParams(
      () =>
        parseChatArchive({
          llmHistory: [],
          nestedAgentsSeen: JSON.parse('{"__proto__":"polluted"}') as unknown,
        }),
      /forbidden key/,
    );

    expect(
      parseConversationMessageSnapshots([
        {
          id: 1,
          role: "assistant",
          content: "hi",
          pending: false,
          aux: {
            thinking: "considering options",
            finishTaskNotice: "done",
            turnError: false,
            turnErrorDetail: { code: "rate_limit", status: 429, providerId: "demo" },
            turnErrorRetry: { attempt: 1, maxAttempts: 3 },
          },
        },
      ]),
    ).toHaveLength(1);
    expectInvalidParams(
      () =>
        parseConversationMessageSnapshots([
          { id: 1, role: "assistant", content: "x", pending: false, aux: { thinking: 42 } },
        ]),
      /aux\.thinking/,
    );
    expectInvalidParams(
      () =>
        parseConversationMessageSnapshots([
          { id: 1, role: "system", content: "x", pending: false },
        ]),
      /role/,
    );
  });

  it("validates provider connect/update/disconnect RPC payloads", () => {
    const connect = parseConnectProviderInstanceRequest({
      extensionId: "built-in/demo",
      providerId: "demo",
      config: { baseUrl: "http://127.0.0.1:8080" },
      credentials: { apiKey: "secret" },
      manualModels: [{ name: "demo-1", profile: { contextLength: 32000, applyPatch: true } }],
      setActiveModel: true,
    });
    expect(connect.extensionId).toBe("built-in/demo");
    expect(connect.manualModels?.[0]?.profile?.contextLength).toBe(32000);

    expectInvalidParams(
      () => parseConnectProviderInstanceRequest({ providerId: "demo" }),
      /extensionId/,
    );
    expectInvalidParams(
      () =>
        parseConnectProviderInstanceRequest({
          extensionId: "built-in/demo",
          providerId: "demo",
          credentials: { apiKey: 123 },
        }),
      /credentials\.apiKey/,
    );
    expectInvalidParams(
      () =>
        parseConnectProviderInstanceRequest({
          extensionId: "built-in/demo",
          providerId: "demo",
          manualModels: [{ name: "m", profile: { unknownFlag: true } }],
        }),
      /unknown key/,
    );
    expectInvalidParams(
      () =>
        parseConnectProviderInstanceRequest({
          extensionId: "built-in/demo",
          providerId: "demo",
          manualModels: [{ name: "m", effort: "high" }],
        }),
      /unknown key/,
    );

    const update = parseUpdateProviderInstanceRequest({
      instanceId: "demo",
      label: null,
      credentials: { apiKey: null },
      credentialChannels: null,
    });
    expect(update.label).toBeNull();
    expectInvalidParams(() => parseUpdateProviderInstanceRequest({}), /instanceId/);
    expectInvalidParams(
      () =>
        parseConnectProviderInstanceRequest({
          extensionId: "built-in/demo",
          providerId: "demo",
          credentials: JSON.parse('{"__proto__":"bad"}') as unknown,
        }),
      /forbidden key/,
    );
    expectInvalidParams(
      () =>
        parseUpdateProviderInstanceRequest({
          instanceId: "demo",
          credentials: JSON.parse('{"__proto__":null}') as unknown,
        }),
      /forbidden key/,
    );
    expectInvalidParams(
      () =>
        parseUpdateProviderInstanceRequest({
          instanceId: "demo",
          credentialChannels: JSON.parse('{"__proto__":{"value":"bad"}}') as unknown,
        }),
      /forbidden key/,
    );

    const disconnect = parseDisconnectProviderInstanceRequest({
      instanceId: "demo",
      extraCredentialSlots: ["apiKey"],
    });
    expect(disconnect.extraCredentialSlots).toEqual(["apiKey"]);
    expectInvalidParams(
      () =>
        parseDisconnectProviderInstanceRequest({
          instanceId: "demo",
          extraCredentialSlots: [""],
        }),
      /extraCredentialSlots\[0\]/,
    );

    const addManual = parseAddManualModelsRequest({
      instanceId: " demo ",
      models: [{ name: "demo-mini", profile: { contextLength: 64_000 } }],
      setActiveModel: true,
    });
    expect(addManual).toEqual({
      instanceId: "demo",
      models: [{ name: "demo-mini", profile: { contextLength: 64_000 } }],
      setActiveModel: true,
    });
    expect(
      parseAddManualModelsRequest({
        instanceId: "demo",
        models: [{ name: "demo-mini" }],
        setActiveModel: { providerId: "demo", name: "demo-mini" },
      }).setActiveModel,
    ).toEqual({ providerId: "demo", name: "demo-mini" });
    expectInvalidParams(
      () => parseAddManualModelsRequest({ instanceId: "demo" }),
      /invalid models: expected array/,
    );
    expectInvalidParams(
      () => parseAddManualModelsRequest({ instanceId: "demo", models: "not-array" }),
      /invalid models: expected array/,
    );
    expectInvalidParams(
      () =>
        parseAddManualModelsRequest({
          instanceId: "demo",
          models: [{ name: "m", effort: "high" }],
        }),
      /unknown key models\[0\]\.effort/,
    );
    expectInvalidParams(
      () =>
        parseAddManualModelsRequest({
          instanceId: "demo",
          models: [{ name: "m" }],
          setActiveModel: null,
        }),
      /setActiveModel/,
    );
  });

  it("validates extension host replies/events, host extension events, hooks, and updateConfig", () => {
    expect(
      parseExtensionHostReplyParams({
        callId: "c1",
        ok: false,
        error: { message: "failed", domainError: { code: "E_FAIL" } },
      }),
    ).toEqual({
      callId: "c1",
      ok: false,
      error: { message: "failed", domainError: { code: "E_FAIL" } },
    });
    expectInvalidParams(() => parseExtensionHostReplyParams({ callId: "c1" }), /missing ok/);

    expect(
      parseExtensionHostClientEvent({ kind: "view.result", requestId: "r1", result: 1 }),
    ).toEqual({ kind: "view.result", requestId: "r1", result: 1 });
    expectInvalidParams(
      () => parseExtensionHostClientEvent({ kind: "unknown.kind" }),
      /invalid event kind/,
    );

    expect(
      parseHostExtensionWebViewEvent({
        extensionId: "ext/a",
        contributionId: "view",
        instanceId: "i1",
        state: {
          viewId: "v1",
          url: "http://127.0.0.1/",
          title: "Home",
          isLoading: false,
          canGoBack: false,
          canGoForward: false,
        },
      }).extensionId,
    ).toBe("ext/a");
    expectInvalidParams(
      () => parseHostExtensionWebViewEvent({ extensionId: "ext/a" }),
      /contributionId/,
    );

    expect(parseHostExtensionEvent({ type: "onStartup" })).toEqual({ type: "onStartup" });
    expectInvalidParams(() => parseHostExtensionEvent({ type: "onBogus" }), /event\.type/);

    expect(
      parseAutomationTriggerPollTargets([
        { automationId: "a1", config: { branch: "main" }, state: { cursor: "1" } },
      ]),
    ).toHaveLength(1);
    expectInvalidParams(
      () => parseAutomationTriggerPollTargets([{ automationId: "a1", config: "bad" }]),
      /config/,
    );

    expect(
      parseSaveHookEntryRequest({
        scope: "workspace",
        event: "preToolUse",
        command: "echo ok",
        timeout: 5000,
      }),
    ).toEqual({
      scope: "workspace",
      event: "preToolUse",
      command: "echo ok",
      timeout: 5000,
    });
    expectInvalidParams(
      () =>
        parseSaveHookEntryRequest({
          scope: "workspace",
          event: "invalidEvent",
          command: "echo ok",
        }),
      /event/,
    );

    const updateConfig = parseUpdateConfigRequest({
      activeModel: { providerId: "studio", name: "studio-pro" },
      agentMode: "plan",
    });
    expect(updateConfig.activeModel).toEqual({ providerId: "studio", name: "studio-pro" });
    expect(updateConfig.agentMode).toBe("plan");
    expectInvalidParams(() => parseUpdateConfigRequest({ activeModel: "bad" }), /activeModel/);
  });
});
