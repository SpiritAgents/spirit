import { describe, expect, it } from "vitest";

import {
  applyConnectFormDefaults,
  isConnectFormFieldVisible,
  isEmptyProviderConfigValue,
  mergeModelProfileOverride,
  ModelKnobValidationError,
  resolveConnectProviderConfig,
  resolveEffectiveKnobs,
  seedConnectFormVisibleValues,
  validateProviderConfigAgainstSchema,
  validateRequiredProviderConfigField,
  type ModelProfile,
} from "./index.js";
import {
  describeModelFromKnowledge,
  modelProfileFromKnowledgeRecord,
} from "./model-knowledge/index.js";
import { classifyPresetError } from "./presets/shared/error-classify.js";
import { findScopedPreviousResponseAnchor } from "./presets/responses.js";

describe("@spiritagent/provider contract helpers", () => {
  it("resolves effective knobs and fails fast on out-of-range selections", () => {
    const profile: ModelProfile = {
      name: "demo-reasoner",
      capabilities: ["languageModel", "image"],
      effort: { values: ["low", "medium", "high"], default: "medium" },
      thinking: { switchable: true, defaultState: "on", blockedEfforts: ["high"] },
      serviceTiers: [{ id: "default" }, { id: "priority", maxInputTokens: 100_000 }],
      modes: ["standard", "pro"],
    };

    // High effort forces thinking on even when user chose thinkingEnabled: false
    expect(
      resolveEffectiveKnobs({
        profile,
        selection: {
          effort: "high",
          thinkingEnabled: false,
          serviceTier: "priority",
          mode: "pro",
        },
        lastInputTokens: 50_000,
      }),
    ).toEqual({
      effort: "high",
      thinking: true,
      serviceTier: "priority",
      mode: "pro",
    });

    // Conditional service tier falls back to declared default above maxInputTokens
    expect(
      resolveEffectiveKnobs({
        profile,
        selection: {
          effort: "default",
          thinkingEnabled: false,
          serviceTier: "priority",
        },
        lastInputTokens: 150_000,
      }),
    ).toEqual({
      thinking: false,
      serviceTier: "default",
    });

    // Unknown profile emits zero knobs
    expect(
      resolveEffectiveKnobs({
        profile: undefined,
        selection: { effort: "high", serviceTier: "priority" },
      }),
    ).toEqual({});

    // Out-of-range effort throws ModelKnobValidationError
    expect(() =>
      resolveEffectiveKnobs({
        profile,
        selection: { effort: "max" },
      }),
    ).toThrow(ModelKnobValidationError);
  });

  it("validates connectForm visibility and static configSchema", () => {
    expect(
      isConnectFormFieldVisible(
        { visibleWhen: { field: "authMode", equals: "iam" } },
        { authMode: "iam" },
      ),
    ).toBe(true);
    expect(
      isConnectFormFieldVisible(
        { visibleWhen: { field: "authMode", in: ["iam", "profile"] } },
        { authMode: "bearer" },
      ),
    ).toBe(false);

    const errors = validateProviderConfigAgainstSchema(
      {
        type: "object",
        required: ["baseUrl"],
        additionalProperties: false,
        properties: {
          baseUrl: { type: "string", format: "url" },
          retries: { type: "integer", minimum: 0, maximum: 5 },
        },
      },
      { baseUrl: "not-a-url", retries: 9, extra: true },
    );
    expect(errors).toHaveLength(3);

    // Unified emptiness check rejects whitespace-only required strings consistently
    expect(isEmptyProviderConfigValue("   ")).toBe(true);
    expect(isEmptyProviderConfigValue(0)).toBe(false);
    expect(validateRequiredProviderConfigField("region", "  ")).toBe(
      'Missing required config field "region".',
    );
    expect(
      validateProviderConfigAgainstSchema(
        { type: "object", required: ["region"], properties: { region: { type: "string" } } },
        { region: "   " },
      ),
    ).toEqual(['Missing required config field "region".']);

    // Unified visibility seeding & default injection
    const form = {
      fields: [
        {
          key: "mode",
          kind: "select" as const,
          target: "config" as const,
          label: "Mode",
          default: "a",
        },
        {
          key: "onlyB",
          kind: "string" as const,
          target: "config" as const,
          label: "Only B",
          default: "injected",
          visibleWhen: { field: "mode", equals: "b" },
        },
      ],
    };
    expect(seedConnectFormVisibleValues(form.fields, { mode: "b", extra: "keep" })).toEqual({
      extra: "keep",
    });
    expect(applyConnectFormDefaults(form, {})).toEqual({ mode: "a" });
    expect(applyConnectFormDefaults(form, { mode: "b" })).toEqual({ mode: "b", onlyB: "injected" });
  });

  it("resolveConnectProviderConfig preserves unmanaged keys on reconnect while clearing omitted managed keys", () => {
    const form = {
      fields: [
        {
          key: "mode",
          kind: "select" as const,
          target: "config" as const,
          label: "Mode",
          default: "a",
        },
        {
          key: "optionalTag",
          kind: "string" as const,
          target: "config" as const,
          label: "Optional Tag",
        },
        {
          key: "onlyB",
          kind: "string" as const,
          target: "config" as const,
          label: "Only B",
          default: "injected",
          visibleWhen: { field: "mode", equals: "b" },
        },
        {
          key: "apiKey",
          kind: "secret" as const,
          target: "credential" as const,
          label: "API Key",
        },
      ],
    };

    const existing = {
      mode: "b",
      optionalTag: "team-a",
      onlyB: "old-b",
      headersJson: '{"X-Custom":"1"}',
    };

    // Reconnect switches mode -> "a", omits optionalTag (explicit clear), omits headersJson (unmanaged).
    expect(resolveConnectProviderConfig(form, { mode: "a" }, existing)).toEqual({
      headersJson: '{"X-Custom":"1"}',
      mode: "a",
    });

    // Reconnect explicitly overriding unmanaged key uses the submitted value.
    expect(
      resolveConnectProviderConfig(form, { mode: "a", headersJson: '{"X-Custom":"2"}' }, existing),
    ).toEqual({
      headersJson: '{"X-Custom":"2"}',
      mode: "a",
    });

    // New instance (no existingConfig) never inherits unmanaged keys.
    expect(resolveConnectProviderConfig(form, { mode: "a" })).toEqual({
      mode: "a",
    });
  });

  it("scopes previous_response_id strictly to same instanceId and model", () => {
    const messages = [
      {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: "from instance A" }],
        providerState: {
          producer: { instanceId: "inst-a", model: "model-1" },
          data: { responseId: "resp_a1" },
        },
      },
      {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: "from instance B" }],
        providerState: {
          producer: { instanceId: "inst-b", model: "model-1" },
          data: { responseId: "resp_b1" },
        },
      },
    ];

    expect(findScopedPreviousResponseAnchor(messages, "inst-a", "model-1")).toEqual({
      responseId: "resp_a1",
      anchorIndex: 0,
    });
    expect(findScopedPreviousResponseAnchor(messages, "inst-b", "model-2")).toBeUndefined();
    expect(findScopedPreviousResponseAnchor(messages, "inst-c", "model-1")).toBeUndefined();
  });

  it("classifies context overflow across provider phrasings and merges user overrides", () => {
    const err = classifyPresetError({
      message: "prompt is too long: 210000 tokens > 200000 maximum",
      statusCode: 400,
    });
    expect(err.kind).toBe("context-overflow");
    expect(err.retryable).toBe(false);

    const merged = mergeModelProfileOverride(
      { name: "m1", capabilities: ["languageModel"], contextLength: 32_000 },
      "m1",
      { contextLength: 64_000, capabilities: ["languageModel", "image"] },
    );
    expect(merged?.contextLength).toBe(64_000);
    expect(merged?.capabilities).toEqual(["languageModel", "image"]);
  });

  it("projects bundled model-knowledge records into neutral ModelProfiles", () => {
    const profile = describeModelFromKnowledge("claude-sonnet-4-5");
    expect(profile).toBeDefined();
    expect(profile?.capabilities).toContain("languageModel");
    expect("thinkingSwitch" in (profile ?? {})).toBe(false);

    // Always-on thinking models via supportsThinkingType: "only"
    const alwaysOnProfile = modelProfileFromKnowledgeRecord("demo-always-think", {
      supportsThinkingType: "only",
    });
    expect(alwaysOnProfile.thinking).toEqual({ always: true });

    // Always-on thinking via thinkingCapabilities (supported: true, types.disabled: false)
    const capAlwaysOn = modelProfileFromKnowledgeRecord("demo-cap-think", {
      thinkingCapabilities: {
        supported: true,
        types: { adaptive: true, disabled: false },
      },
    });
    expect(capAlwaysOn.thinking).toEqual({ always: true });

    // Bundled always-on thinking models resolve to { always: true }
    expect(describeModelFromKnowledge("deepseek-r1")?.thinking).toEqual({ always: true });
    expect(describeModelFromKnowledge("claude-opus-5.5")?.thinking).toEqual({ always: true });
    // Switchable models keep { switchable: true } even when types.disabled === false (between_tools)
    expect(describeModelFromKnowledge("claude-sonnet-5.5")?.thinking).toEqual({
      switchable: true,
      defaultState: "on",
      blockedEfforts: ["xhigh", "max"],
    });
  });

  it("resolves default/always-on thinking knobs when selection is undefined", () => {
    expect(
      resolveEffectiveKnobs({
        profile: {
          name: "always-think",
          capabilities: ["languageModel"],
          thinking: { always: true },
        },
        selection: undefined,
      }),
    ).toEqual({ thinking: true });

    expect(
      resolveEffectiveKnobs({
        profile: {
          name: "default-on-think",
          capabilities: ["languageModel"],
          thinking: { switchable: true, defaultState: "on" },
        },
        selection: undefined,
      }),
    ).toEqual({ thinking: true });
  });

  it("validates nested object additionalProperties in validateProviderConfigAgainstSchema", () => {
    const errors = validateProviderConfigAgainstSchema(
      {
        type: "object",
        properties: {
          headers: {
            type: "object",
            additionalProperties: { type: "string", minLength: 1 },
          },
          strictObj: {
            type: "object",
            additionalProperties: false,
          },
        },
      },
      {
        headers: { "X-Good": "ok", "X-Bad": 123, "X-Empty": "" },
        strictObj: { forbidden: true },
      },
    );
    expect(errors).toContain('Config field "headers.X-Bad" must be a string.');
    expect(errors).toContain('Config field "headers.X-Empty" must be at least 1 characters.');
    expect(errors).toContain('Unknown config field "strictObj.forbidden".');
  });

  it("unwraps AI_RetryError.lastError when classifying exhausted retry errors", () => {
    const retryErr = {
      name: "AI_RetryError",
      message: "Failed after 3 attempts. Last error: Too Many Requests",
      lastError: {
        name: "AI_APICallError",
        message: "Too Many Requests",
        statusCode: 429,
        responseHeaders: { "x-request-id": "req-429" },
        responseBody: JSON.stringify({
          error: { code: "rate_limit_exceeded", message: "Slow down" },
        }),
      },
    };
    const classified = classifyPresetError(retryErr);
    expect(classified.kind).toBe("rate-limit");
    expect(classified.retryable).toBe(true);
    expect(classified.detail).toEqual({
      status: 429,
      code: "rate_limit_exceeded",
      requestId: "req-429",
    });

    // Respects nonRetryableCodes on unwrapped lastError
    const nonRetry = classifyPresetError(retryErr, {
      nonRetryableCodes: new Set(["rate_limit_exceeded"]),
    });
    expect(nonRetry.retryable).toBe(false);

    // Unwraps context-overflow inside lastError
    const overflowRetry = classifyPresetError({
      name: "AI_RetryError",
      message: "Failed after 2 attempts",
      lastError: {
        statusCode: 400,
        message: "context_length_exceeded: prompt is too long",
      },
    });
    expect(overflowRetry.kind).toBe("context-overflow");
    expect(overflowRetry.retryable).toBe(false);
  });

  it("extracts array-wrapped JSON, capital-Message, and plain-text responseBody payloads", () => {
    const arrayWrapped = classifyPresetError({
      statusCode: 400,
      message: "Bad Request",
      responseBody: JSON.stringify([
        {
          error: {
            code: 400,
            message:
              "The input token count (2000000) exceeds the maximum number of tokens allowed.",
          },
        },
      ]),
    });
    expect(arrayWrapped.kind).toBe("context-overflow");
    expect(arrayWrapped.retryable).toBe(false);
    expect(arrayWrapped.message).toContain("exceeds the maximum number of tokens allowed");

    const capitalMessage = classifyPresetError({
      statusCode: 400,
      message: "Bad Request",
      responseBody: JSON.stringify({
        Message: "Input is too long for requested model.",
      }),
    });
    expect(capitalMessage.kind).toBe("context-overflow");
    expect(capitalMessage.retryable).toBe(false);
    expect(capitalMessage.message).toContain("Input is too long for requested model.");

    const plainText = classifyPresetError({
      statusCode: 400,
      message: "Bad Request",
      responseBody: "prompt is too long: 150000 tokens",
    });
    expect(plainText.kind).toBe("context-overflow");
    expect(plainText.retryable).toBe(false);
    expect(plainText.message).toContain("prompt is too long: 150000 tokens");

    expect(
      classifyPresetError(
        new Error("ValidationException: Input exceeds the model's maximum token limit."),
      ).kind,
    ).toBe("context-overflow");
    expect(classifyPresetError(new Error("Prompt exceeds the context.")).kind).toBe(
      "context-overflow",
    );
  });
});
