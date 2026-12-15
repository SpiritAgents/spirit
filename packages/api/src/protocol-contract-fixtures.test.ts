/// <reference types="node" />

import fs from "node:fs";

import type {
  ChatArchive,
  SubagentSessionSummary,
  ToolApprovalRequest,
} from "@spiritagent/agent-core";
import { EFFORT_TOKENS, type EffortToken } from "@spiritagent/provider";
import { describe, expect, it } from "vitest";

import type { ApprovalLevel } from "./approval-level.js";
import type { DesktopToolRequest } from "./contracts.js";
import { DomainError, domainErrorPayload, type DomainErrorPayload } from "./errors.js";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelResponse,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderAuthorizationStepDto,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderListCatalogResponse,
  ProviderListInstancesResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderModelsListResponse,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesRequest,
  ProviderModelsUpdatePreferencesResponse,
} from "./provider-types.js";
import type { SessionRewindWarning, StoredSessionListItem } from "./stored-sessions.js";
import type { HostMcpStatusSnapshot, HostTodoRecord } from "./tools.js";
import type {
  AskQuestionsRequest,
  AskQuestionsResult,
  ConversationMessageSnapshot,
  DesktopExtensionAuthor,
  DesktopExtensionCliUiHookEntry,
  DesktopExtensionDesktopCssEntry,
  DesktopExtensionSettingDefinition,
  DesktopTodoItem,
  FileRewindWarning,
  McpStatusSnapshot,
  PendingAssistantAux,
  PendingMcpResource,
  SessionAbortRequest,
  SessionAbortResponse,
  SessionTurnFinishedNotification,
  TurnErrorDetailSnapshot,
} from "./types.js";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "./workspace-trust.js";

/**
 * Canonical TS <-> Rust wire contract fixtures.
 *
 * Every field is statically checked against `@spiritagent/api` types via `satisfies`, and verified
 * at runtime to match `protocol-contract-fixtures.json` — the exact JSON file deserialized by
 * `apps/cli/tests/protocol_contract.rs`.
 */
const canonicalFixtures = {
  domainError: {
    payload: {
      code: "session_not_found",
      params: {
        sessionId: "session-contract-01",
      },
    } satisfies DomainErrorPayload,
    rpcError: {
      code: -32000,
      message: "Session not found",
      data: {
        domainError: {
          code: "session_not_found",
          params: {
            sessionId: "session-contract-01",
          },
        } satisfies DomainErrorPayload,
      },
    },
    turnErrorDetail: {
      code: "rate_limit_exceeded",
      status: 429,
      param: "max_output_tokens",
      requestId: "req-contract-429",
      providerId: "local-gateway",
    } satisfies TurnErrorDetailSnapshot,
  },
  session: {
    approvalLevels: ["default", "bypass-approval"] satisfies ApprovalLevel[],
    storedSessionListItem: {
      sessionId: "session-contract-01",
      kind: "default",
      displayName: "Protocol Contract Fixture",
      workspaceRoot: "/workspace/sample-project",
      gitBranch: "main",
      pinnedAtUnixMs: 1760000001000,
      modifiedAtUnixMs: 1760000005000,
      transcriptPath: "/data/sessions/session-contract-01/transcript.jsonl",
    } satisfies StoredSessionListItem,
    conversationMessages: [
      {
        id: 1,
        role: "user",
        content: "Inspect the project manifest and summarize pending tasks.",
        pending: false,
      },
      {
        id: 2,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-shell-1",
          parentToolCallId: "call-exec-0",
          toolName: "shell",
          providerToolLabel: "Workspace Shell",
          phase: "succeeded",
          headline: "Ran shell command",
          headlineDetail: "pnpm --filter @spiritagent/api run test",
          resultDetail: "exit 0",
          resultDetailTone: "default",
          detailLines: ["PASS protocol-contract-fixtures.test.ts"],
          argsExcerpt: '{"command":"pnpm --filter @spiritagent/api run test"}',
          outputExcerpt: "1 passed",
          imagePaths: ["/workspace/sample-project/artifacts/chart.png"],
          videoPaths: ["/workspace/sample-project/artifacts/demo.mp4"],
          suppressExpand: false,
        },
        pending: false,
      },
      {
        id: 3,
        role: "assistant",
        content: "Completed the inspection.",
        aux: {
          thinking: "Verified all fixture invariants.",
          compaction: "Compacted 4 earlier turns.",
          finishTaskNotice: "Task completed cleanly.",
          turnError: true,
          turnErrorDetail: {
            code: "rate_limit_exceeded",
            status: 429,
            param: "max_output_tokens",
            requestId: "req-contract-429",
            providerId: "local-gateway",
          },
        },
        pending: false,
      },
      {
        id: 4,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-preview-1",
          toolName: "read_file",
          phase: "preview",
          headline: "Reading file",
          detailLines: [],
        },
        pending: true,
      },
      {
        id: 5,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-approval-1",
          toolName: "edit_file",
          phase: "pending-approval",
          headline: "Awaiting approval",
          detailLines: ["src/index.ts"],
        },
        pending: true,
      },
      {
        id: 6,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-running-1",
          toolName: "grep",
          phase: "running",
          headline: "Searching files",
          detailLines: ["pattern: protocol"],
        },
        pending: true,
      },
      {
        id: 7,
        role: "assistant",
        content: "",
        tool: {
          toolCallId: "call-failed-1",
          toolName: "web_fetch",
          phase: "failed",
          headline: "Fetch failed",
          resultDetail: "network disabled",
          resultDetailTone: "failed",
          detailLines: ["offline mode"],
        },
        pending: false,
      },
    ] satisfies ConversationMessageSnapshot[],
    hostTodoRecords: [
      {
        id: "todo-1",
        title: "Verify schema parity",
        status: "pending",
        createdAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000002000,
      },
      {
        id: "todo-2",
        title: "Run contract tests",
        status: "in_progress",
        createdAtUnixMs: 1760000002000,
        updatedAtUnixMs: 1760000003000,
      },
      {
        id: "todo-3",
        title: "Archive transcript",
        status: "completed",
        createdAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000004000,
        completedAtUnixMs: 1760000004000,
      },
    ] satisfies HostTodoRecord[] satisfies DesktopTodoItem[],
    fileRewindWarnings: [
      {
        changeId: "chg-1",
        path: "src/created.ts",
        action: "create_file",
        message: "File was modified after checkpoint",
      },
      {
        changeId: "chg-2",
        path: "src/edited.ts",
        action: "edit_file",
        message: "Conflict detected while restoring edit",
      },
      {
        path: "src/removed.ts",
        action: "delete_file",
        message: "Original file backup missing",
      },
    ] satisfies SessionRewindWarning[] satisfies FileRewindWarning[],
    subagentSessionSummaries: [
      {
        sessionId: "sub-1",
        parentToolCallId: "call-sub-1",
        title: "Inspect API contracts",
        status: "running",
        startedAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000002000,
        latestMessage: "Scanning wire DTOs",
      },
      {
        sessionId: "sub-2",
        parentToolCallId: "call-sub-2",
        title: "Audit boundary rules",
        status: "completed",
        startedAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000005000,
        completedAtUnixMs: 1760000005000,
        finalOutput: "All checks passed.",
      },
      {
        sessionId: "sub-3",
        parentToolCallId: "call-sub-3",
        title: "Verify build output",
        status: "failed",
        startedAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000006000,
        completedAtUnixMs: 1760000006000,
        error: "Exit code 1",
      },
      {
        sessionId: "sub-4",
        parentToolCallId: "call-sub-4",
        title: "Wait for approval",
        status: "blocked",
        startedAtUnixMs: 1760000001000,
        updatedAtUnixMs: 1760000007000,
        latestMessage: "Waiting for user decision",
      },
    ] satisfies SubagentSessionSummary[],
    archivedLlmMessages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Review this diagram." },
          { type: "image", path: "/workspace/sample-project/diagram.png" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Checking file contents." }],
        toolCalls: [
          {
            id: "call-read-1",
            name: "read_file",
            argumentsJson: '{"path":"README.md"}',
          },
        ],
        providerState: {
          continuationToken: "tok-contract-01",
        },
      },
      {
        role: "tool",
        content: [{ type: "text", text: "# Sample Project" }],
        toolCallId: "call-read-1",
      },
    ] satisfies ChatArchive["llmHistory"],
    assistantAuxArchiveEntries: [
      {
        messageIndex: 1,
        thinking: "Checked manifest fields.",
        compaction: "Summarized earlier turns.",
        finishTaskNotice: "All contract checks succeeded.",
      },
    ] satisfies ChatArchive["assistantAux"],
    pendingAssistantAux: [
      {
        kind: "thinking",
        statusText: "Thinking",
        detailText: "Comparing Rust and TypeScript DTOs",
      },
      {
        kind: "compacting",
        statusText: "Compacting history",
      },
    ] satisfies PendingAssistantAux[],
    pendingMcpResource: {
      server: "docs-server",
      displayName: "Architecture Guide",
      uri: "docs://architecture/overview",
      mimeType: "text/markdown",
      readAtUnixMs: 1760000009000,
      content: "# Architecture Overview",
    } satisfies PendingMcpResource,
    mcpStatusSnapshots: [
      {
        revision: 1,
        state: "idle",
        configuredServers: 2,
        loadedServers: 0,
        cachedTools: 0,
      },
      {
        revision: 2,
        state: "loading",
        configuredServers: 2,
        loadedServers: 1,
        cachedTools: 3,
      },
      {
        revision: 3,
        state: "ready",
        configuredServers: 2,
        loadedServers: 2,
        cachedTools: 8,
      },
      {
        revision: 4,
        state: "error",
        configuredServers: 2,
        loadedServers: 1,
        cachedTools: 3,
        lastError: "Server handshake timed out",
      },
    ] satisfies McpStatusSnapshot[] satisfies HostMcpStatusSnapshot[],
    sessionAbortRequests: [
      {
        sessionId: "session-contract-01",
      },
      {
        sessionId: "session-contract-01",
        clientTurnId: "turn-contract-02",
      },
    ] satisfies SessionAbortRequest[],
    sessionAbortResponses: [
      {
        ok: true,
        outcome: "aborted-active",
        clientTurnId: "turn-contract-01",
      },
      {
        ok: true,
        outcome: "cancelled-queued",
        clientTurnId: "turn-contract-02",
      },
      {
        ok: true,
        outcome: "no-op",
      },
    ] satisfies SessionAbortResponse[],
    sessionTurnFinishedNotifications: [
      {
        sessionId: "session-contract-01",
        stopReason: "completed",
        clientTurnId: "turn-contract-01",
      },
      {
        sessionId: "session-contract-01",
        stopReason: "cancelled",
        clientTurnId: "turn-contract-02",
        queued: true,
      },
      {
        sessionId: "session-contract-01",
        stopReason: "failed",
        clientTurnId: "turn-contract-03",
      },
    ] satisfies SessionTurnFinishedNotification[],
  },
  provider: {
    effortTokens: [
      "default",
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ] satisfies EffortToken[],
    listCatalogResponse: {
      items: [
        {
          extensionId: "spirit.provider.local-gateway",
          providerId: "local-gateway",
          displayName: "Local Gateway",
          defaultDisplayName: "Local Gateway",
          iconDataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
          iconMonochrome: true,
          featured: true,
          capabilities: ["chat", "jsonSchema", "catalog"],
          models: {
            catalog: true,
            manual: true,
          },
          credentialSlots: [
            {
              key: "apiKey",
              envHint: "SPIRIT_GATEWAY_API_KEY",
              required: true,
            },
          ],
          configSchema: {
            type: "object",
            properties: {
              baseUrl: {
                type: "string",
                format: "uri",
              },
              authMode: {
                type: "string",
                enum: ["token", "oauth"],
              },
              timeoutSeconds: {
                type: "integer",
                minimum: 5,
                maximum: 300,
              },
            },
            required: ["baseUrl"],
            additionalProperties: false,
          },
          connectForm: {
            fields: [
              {
                key: "baseUrl",
                kind: "url",
                target: "config",
                label: "Gateway URL",
                description: "Base endpoint for model requests",
                placeholder: "https://gateway.example.invalid/v1",
                required: true,
                default: "https://gateway.example.invalid/v1",
                helpUrl: "https://docs.example.invalid/gateway",
              },
              {
                key: "authMode",
                kind: "select",
                target: "config",
                label: "Authentication Mode",
                required: true,
                default: "token",
                options: [
                  {
                    value: "token",
                    label: "API Token",
                    description: "Authenticate with a static bearer token",
                  },
                  {
                    value: "oauth",
                    label: "Device Authorization",
                    description: "Sign in through browser or device code",
                  },
                ],
              },
              {
                key: "apiKey",
                kind: "secret",
                target: "credential",
                label: "API Token",
                required: true,
                envHint: "SPIRIT_GATEWAY_API_KEY",
                visibleWhen: {
                  field: "authMode",
                  equals: "token",
                },
              },
              {
                key: "strictTls",
                kind: "boolean",
                target: "config",
                label: "Verify TLS Certificates",
                required: false,
                default: true,
                visibleWhen: {
                  field: "authMode",
                  in: ["token", "oauth"],
                },
              },
              {
                key: "timeoutSeconds",
                kind: "number",
                target: "config",
                label: "Timeout (Seconds)",
                required: false,
                default: 60,
              },
            ],
          },
          authorization: "device-oauth",
          setupView: "gateway-setup",
          catalogTtlMs: 300000,
        },
      ],
    } satisfies ProviderListCatalogResponse,
    listInstancesResponse: {
      instances: [
        {
          id: "local-gateway",
          extensionId: "spirit.provider.local-gateway",
          provider: "local-gateway",
          label: "Primary Gateway",
          enabled: true,
          status: "ready",
          credentialsConfigured: true,
          configErrors: [],
          models: [
            {
              name: "studio-reasoner-v1",
              inCatalog: true,
              isManual: false,
              preferences: {
                effort: "high",
                thinkingEnabled: true,
                serviceTier: "priority",
                mode: "deep",
              },
              profile: {
                name: "studio-reasoner-v1",
                displayName: "Studio Reasoner v1",
                capabilities: ["languageModel", "image"],
                contextLength: 200000,
                outputLimit: 16384,
                effort: {
                  values: ["low", "medium", "high", "max"],
                  default: "medium",
                },
                thinking: {
                  switchable: true,
                  defaultState: "on",
                  blockedEfforts: ["none"],
                },
                serviceTiers: [
                  {
                    id: "priority",
                    displayName: "Fast",
                    description: "Lower-latency queue for interactive turns",
                    maxInputTokens: 128000,
                  },
                ],
                modes: ["standard", "deep"],
                applyPatch: true,
                pricing: {
                  inputPerTokenUsd: "0.000002",
                  outputPerTokenUsd: "0.000008",
                },
                source: "catalog",
              },
              profileSource: "catalog",
            },
            {
              name: "studio-manual-v0",
              inCatalog: false,
              isManual: true,
              preferences: {
                effort: "xhigh",
              },
              profile: {
                name: "studio-manual-v0",
                displayName: "Studio Manual v0",
                capabilities: ["languageModel"],
                thinking: {
                  always: true,
                },
                source: "described",
              },
              profileSource: "described",
              knobsError: "Effort level xhigh is not supported by studio-manual-v0",
              knobsErrorField: "effort",
            },
          ],
          catalog: {
            state: "ready",
            refreshing: false,
            fetchedAtUnixMs: 1760000010000,
            stale: false,
          },
        },
        {
          id: "backup-gateway",
          extensionId: "spirit.provider.backup-gateway",
          provider: "backup-gateway",
          label: "Backup Gateway",
          enabled: false,
          status: "unavailable",
          unavailableReason: "instance-disabled",
          unavailableDetail: "Disabled in workspace settings",
          credentialsConfigured: false,
          configErrors: ["Missing baseUrl configuration"],
          models: [],
        },
      ],
      activeModel: {
        providerId: "local-gateway",
        name: "studio-reasoner-v1",
      },
      secondaryLanguageModel: {
        providerId: "local-gateway",
        name: "studio-fast-v1",
      },
      imageGenerationModel: {
        providerId: "local-gateway",
        name: "studio-image-v1",
      },
      videoGenerationModel: {
        providerId: "local-gateway",
        name: "studio-video-v1",
      },
    } satisfies ProviderListInstancesResponse,
    connectRequest: {
      extensionId: "spirit.provider.local-gateway",
      providerId: "local-gateway",
      requestedSlug: "team-gateway",
      label: "Team Gateway",
      enabled: true,
      config: {
        baseUrl: "https://gateway.example.invalid/v1",
        timeoutSeconds: 60,
      },
      credentialChannels: {
        apiKey: {
          env: "SPIRIT_GATEWAY_API_KEY",
        },
        backupKey: {
          keyring: {
            service: "spirit-test-service",
            account: "provider::team-gateway::backupKey",
          },
        },
      },
      manualModels: [
        {
          name: "studio-manual-v1",
          profile: {
            capabilities: ["languageModel"],
            contextLength: 128000,
          },
        },
      ],
      setActiveModel: {
        providerId: "team-gateway",
        name: "studio-reasoner-v1",
      },
      skipTestConnection: false,
      primeCatalog: true,
    } satisfies ProviderConnectRequest,
    connectResponse: {
      instance: {
        id: "team-gateway",
        extensionId: "spirit.provider.local-gateway",
        provider: "local-gateway",
        label: "Team Gateway",
        enabled: true,
        config: {
          baseUrl: "https://gateway.example.invalid/v1",
          timeoutSeconds: 60,
        },
        credentialSlots: ["apiKey", "backupKey"],
        manualModels: [
          {
            name: "studio-manual-v1",
            profile: {
              capabilities: ["languageModel"],
              contextLength: 128000,
            },
          },
        ],
      },
      activeModel: {
        providerId: "team-gateway",
        name: "studio-reasoner-v1",
      },
    } satisfies ProviderConnectResponse,
    modelsListResponse: {
      instanceId: "team-gateway",
      models: [
        {
          name: "studio-reasoner-v1",
          inCatalog: true,
          isManual: false,
          preferences: {
            effort: "medium",
          },
          profile: {
            name: "studio-reasoner-v1",
            displayName: "Studio Reasoner v1",
            capabilities: ["languageModel"],
            contextLength: 200000,
            source: "catalog",
          },
          profileSource: "catalog",
        },
      ],
      catalog: {
        state: "ready",
        refreshing: false,
        fetchedAtUnixMs: 1760000010000,
        stale: false,
      },
    } satisfies ProviderModelsListResponse,
    modelsRefreshResponse: {
      instanceId: "team-gateway",
      models: [
        {
          name: "studio-reasoner-v1",
          inCatalog: true,
          isManual: false,
          profile: {
            name: "studio-reasoner-v1",
            displayName: "Studio Reasoner v1",
            capabilities: ["languageModel", "image"],
            contextLength: 200000,
            outputLimit: 16384,
            source: "catalog",
          },
          profileSource: "catalog",
        },
      ],
      catalog: {
        state: "ready",
        refreshing: false,
        fetchedAtUnixMs: 1760000012000,
        stale: false,
      },
    } satisfies ProviderModelsRefreshResponse,
    manualModelsAddRequest: {
      instanceId: "team-gateway",
      models: [
        {
          name: "studio-manual-v2",
          profile: {
            capabilities: ["languageModel"],
          },
        },
      ],
      setActiveModel: true,
    } satisfies ProviderManualModelsAddRequest,
    manualModelsAddResponse: {
      instance: {
        id: "team-gateway",
        extensionId: "spirit.provider.local-gateway",
        provider: "local-gateway",
        label: "Team Gateway",
        enabled: true,
        config: {
          baseUrl: "https://gateway.example.invalid/v1",
        },
        credentialSlots: ["apiKey"],
        manualModels: [
          {
            name: "studio-manual-v2",
            profile: {
              capabilities: ["languageModel"],
            },
          },
        ],
      },
      added: ["studio-manual-v2"],
    } satisfies ProviderManualModelsAddResponse,
    modelsUpdatePreferencesRequest: {
      instanceId: "team-gateway",
      modelName: "studio-fast-v1",
      patch: {
        effort: "high",
        serviceTier: null,
      },
    } satisfies ProviderModelsUpdatePreferencesRequest,
    modelsUpdatePreferencesResponse: {
      instance: {
        id: "team-gateway",
        extensionId: "spirit.provider.local-gateway",
        provider: "local-gateway",
        label: "Team Gateway",
        enabled: true,
        config: {
          baseUrl: "https://gateway.example.invalid/v1",
        },
        credentialSlots: ["apiKey"],
        modelPreferences: {
          "studio-fast-v1": {
            effort: "high",
          },
        },
      },
      modelName: "studio-fast-v1",
      preferences: {
        effort: "high",
      },
    } satisfies ProviderModelsUpdatePreferencesResponse,
    authBeginRequest: {
      extensionId: "spirit.provider.local-gateway",
      providerId: "local-gateway",
      requestedSlug: "team-gateway",
      config: {
        baseUrl: "https://gateway.example.invalid/v1",
      },
      loopbackAvailable: true,
    } satisfies ProviderAuthBeginRequest,
    authBeginResponse: {
      sessionId: "auth-sess-01",
      instanceId: "team-gateway",
      status: "running",
      step: {
        type: "open-url",
        url: "https://auth.example.invalid/authorize?state=contract",
        requiresLoopback: true,
        message: "Complete sign-in in your browser.",
      },
      configPatch: {
        authMode: "oauth",
      },
    } satisfies ProviderAuthBeginResponse,
    authPollRequest: {
      sessionId: "auth-sess-01",
      advance: true,
    } satisfies ProviderAuthPollRequest,
    authPollResponse: {
      sessionId: "auth-sess-01",
      extensionId: "spirit.provider.local-gateway",
      providerId: "local-gateway",
      instanceId: "team-gateway",
      status: "completed",
      step: {
        type: "completed",
        accountLabel: "team@example.invalid",
        credentialSlots: ["oauthToken"],
        configPatch: {
          tenant: "contract-org",
        },
      },
      configPatch: {
        tenant: "contract-org",
      },
    } satisfies ProviderAuthPollResponse,
    authCancelResponse: {
      ok: true,
    } satisfies ProviderAuthCancelResponse,
    authorizationSteps: [
      {
        type: "open-url",
        url: "https://auth.example.invalid/authorize",
        requiresLoopback: false,
        message: "Open link to sign in.",
      },
      {
        type: "device-code",
        verificationUrl: "https://auth.example.invalid/device",
        userCode: "ABCD-1234",
        expiresInSeconds: 600,
        message: "Enter the code shown above.",
      },
      {
        type: "completed",
        accountLabel: "operator@example.invalid",
        credentialSlots: ["oauthToken", "refreshToken"],
        configPatch: {
          region: "local",
        },
      },
      {
        type: "failed",
        message: "Authorization timed out.",
        code: "auth_timeout",
      },
    ] satisfies ProviderAuthorizationStepDto[],
  },
  interaction: {
    askQuestionsRequest: {
      title: "Deployment Target",
      questions: [
        {
          id: "env",
          title: "Choose environments to verify",
          allowMultiple: true,
          options: [
            {
              id: "staging",
              label: "Staging",
              summary: "Pre-release validation cluster",
            },
            {
              id: "canary",
              label: "Canary",
            },
          ],
        },
      ],
    } satisfies AskQuestionsRequest,
    askQuestionsResults: [
      {
        status: "answered",
        answers: [
          {
            questionId: "env",
            selectedOptionIds: ["staging"],
            customText: "Run smoke checks first",
          },
        ],
      },
      {
        status: "skipped",
        answers: [],
      },
    ] satisfies AskQuestionsResult[],
    workspaceCapabilityTrustRequest: {
      workspaceRoot: "/workspace/sample-project",
      contentHash: "sha256:0123456789abcdef",
      hashChanged: true,
      hooks: [
        {
          event: "preToolUse",
          command: "node scripts/check-hook.mjs",
          resolvedPath: "/workspace/sample-project/.spirit/hooks.json",
        },
      ],
    } satisfies WorkspaceCapabilityTrustRequest,
    workspaceCapabilityTrustDecisions: [
      "allowOnce",
      "deny",
      "alwaysTrust",
    ] satisfies WorkspaceCapabilityTrustDecision[],
    desktopToolRequests: [
      {
        name: "shell",
        command: "pnpm --filter @spiritagent/api run test",
        reason: "Run API unit tests",
      },
      {
        name: "read_file",
        path: "packages/api/src/contracts.ts",
        offset: 1,
        limit: 50,
      },
      {
        name: "apply_patch",
        operation: {
          type: "update_file",
          path: "src/example.ts",
          diff: "@@ -1 +1 @@\n-old\n+new\n",
        },
      },
      {
        name: "ask_questions",
        title: "Deployment Target",
        questions: [
          {
            id: "env",
            title: "Choose environments to verify",
            allowMultiple: true,
            options: [
              {
                id: "staging",
                label: "Staging",
                summary: "Pre-release validation cluster",
              },
            ],
          },
        ],
      },
      {
        name: "todo_write",
        todos: [
          {
            id: "todo-1",
            title: "Verify schema parity",
            status: "in_progress",
          },
        ],
      },
    ] satisfies DesktopToolRequest[],
    mcpAccessApprovalRequests: [
      {
        kind: "mcp_access",
        server: "browser",
        title: "Allow Spirit to use https://example.invalid?",
        serverTitle: "Browser",
      },
      {
        kind: "mcp_access",
        server: "spirit",
        title: "Allow Spirit to move this session to /workspace/sample-project?",
        body: "/workspace/sample-project",
      },
    ] satisfies ToolApprovalRequest[],
  },
  cliPublic: {
    extensionAuthor: {
      name: "Spirit Contributors",
      email: "contributors@example.invalid",
      url: "https://example.invalid/spirit",
    } satisfies DesktopExtensionAuthor,
    extensionDesktopCssEntry: {
      path: "styles/theme.css",
      media: "(prefers-color-scheme: dark)",
    } satisfies DesktopExtensionDesktopCssEntry,
    extensionCliUiHookEntry: {
      slot: "status-bar",
      variant: "compact",
      tokens: {
        foreground: "#f5f5f5",
        border: "#333333",
        accent: "#4c8bf5",
      },
      prefix: "[",
      suffix: "]",
    } satisfies DesktopExtensionCliUiHookEntry,
    extensionSettingEntry: {
      key: "logLevel",
      type: "select",
      title: "Log Level",
      description: "Controls diagnostic verbosity",
      placeholder: "Select a level",
      required: true,
      defaultValue: "info",
      options: [
        {
          value: "info",
          label: "Info",
          description: "Standard operational messages",
        },
        {
          value: "debug",
          label: "Debug",
        },
      ],
    } satisfies DesktopExtensionSettingDefinition,
  },
};

describe("TS <-> Rust protocol contract fixtures", () => {
  const fixturePath = new URL("./protocol-contract-fixtures.json", import.meta.url);
  const parsedJson: unknown = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

  it("matches the shared JSON fixture file on disk exactly", () => {
    expect(parsedJson).toEqual(canonicalFixtures);
  });

  it("keeps DomainError wire payload aligned with DomainError helpers", () => {
    const { payload, rpcError } = canonicalFixtures.domainError;
    const err = new DomainError(payload.code, rpcError.message, payload.params);
    expect(domainErrorPayload(err)).toEqual(payload);
    expect(domainErrorPayload(rpcError.data)).toEqual(payload);
  });

  it("covers all canonical effort tokens, authorization steps, and tool block phases", () => {
    expect(canonicalFixtures.provider.effortTokens).toEqual([...EFFORT_TOKENS]);
    expect(canonicalFixtures.provider.authorizationSteps.map((step) => step.type)).toEqual([
      "open-url",
      "device-code",
      "completed",
      "failed",
    ]);
    const toolPhases = canonicalFixtures.session.conversationMessages
      .map((message) => message.tool?.phase)
      .filter((phase): phase is NonNullable<typeof phase> => phase !== undefined);
    expect(new Set(toolPhases)).toEqual(
      new Set(["preview", "pending-approval", "running", "succeeded", "failed"]),
    );
  });
});
