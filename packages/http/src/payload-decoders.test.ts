import { describe, expect, it } from "vitest";

import {
  BadRequestError,
  decodeApprovalDecision,
  decodeAskQuestionsResult,
  decodeAutomationTrigger,
  decodeClientHost,
  decodeExtensionSettingValues,
  decodeJsonObject,
  decodeModelRef,
  decodeOptionalChipNavigateMeta,
  decodeProviderManualModelEntry,
  decodeProviderModelPreferencesPatch,
  decodeUpdateConfigRequest,
  decodeWebWindowId,
  decodeWorkspaceToolTabs,
  optionalBoolean,
  optionalFiniteNumber,
  optionalObject,
  optionalString,
  requireBoolean,
  requireEnum,
  requireFiniteNumber,
  requireNullableString,
  requireObject,
  requireString,
  requireStringArray,
} from "./payload-decoders.js";

function expectBadRequest(fn: () => unknown, pattern?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(BadRequestError);
  expect((caught as BadRequestError).statusCode).toBe(400);
  if (pattern) {
    expect((caught as BadRequestError).message).toMatch(pattern);
  }
}

describe("payload-decoders primitives", () => {
  it("validates objects, strings, booleans, finite numbers, enums, and arrays", () => {
    expect(requireObject({ a: 1 })).toEqual({ a: 1 });
    expect(optionalObject(undefined)).toEqual({});
    expect(optionalObject({ ok: true })).toEqual({ ok: true });

    expect(requireString({ name: "demo" }, "name", { nonEmpty: true })).toBe("demo");
    expect(requireString({ name: "  trimmed  " }, "name", { trim: true })).toBe("trimmed");
    expect(requireString({ empty: "" }, "empty")).toBe("");
    expect(optionalString({}, "name")).toBeUndefined();
    expect(optionalString({ name: "ok" }, "name")).toBe("ok");

    expect(requireNullableString({ id: null }, "id")).toBeNull();
    expect(requireNullableString({ id: "call-1" }, "id")).toBe("call-1");

    expect(requireBoolean({ enabled: true }, "enabled")).toBe(true);
    expect(requireBoolean({ enabled: false }, "enabled")).toBe(false);
    expect(optionalBoolean({}, "enabled")).toBeUndefined();

    expect(requireFiniteNumber({ count: 0 }, "count")).toBe(0);
    expect(requireFiniteNumber({ count: 42 }, "count")).toBe(42);
    expect(optionalFiniteNumber({}, "count")).toBeUndefined();

    expect(requireEnum({ mode: "local" }, "mode", ["local", "worktree"] as const)).toBe("local");
    expect(requireStringArray({ ids: ["a", "b"] }, "ids")).toEqual(["a", "b"]);
    expect(requireStringArray({ ids: [] }, "ids")).toEqual([]);
    expect(decodeWebWindowId(undefined)).toBe("web");
    expect(decodeWebWindowId(null)).toBe("web");
    expect(decodeWebWindowId("  win-2  ")).toBe("win-2");
    expect(decodeJsonObject({ nested: [1, "a", true, null] }, "cfg")).toEqual({
      nested: [1, "a", true, null],
    });
  });

  it("throws BadRequestError (400) instead of coercing missing or wrong-typed fields", () => {
    expectBadRequest(() => requireObject(null));
    expectBadRequest(() => requireObject([]));
    expectBadRequest(() => requireObject("str"));
    expectBadRequest(() => optionalObject(["not-an-object"]));

    expectBadRequest(() => requireString({}, "name"), /name/);
    expectBadRequest(() => requireString({ name: 123 }, "name"), /name/);
    expectBadRequest(() => requireString({ name: "   " }, "name", { nonEmpty: true }), /non-empty/);
    expectBadRequest(() => optionalString({ name: 42 }, "name"), /name/);

    expectBadRequest(() => requireNullableString({}, "parentToolCallId"));
    expectBadRequest(() => requireNullableString({ parentToolCallId: 99 }, "parentToolCallId"));

    expectBadRequest(() => requireBoolean({}, "enabled"));
    expectBadRequest(() => requireBoolean({ enabled: "true" }, "enabled"));
    expectBadRequest(() => optionalBoolean({ enabled: 1 }, "enabled"));

    expectBadRequest(() => requireFiniteNumber({}, "messageId"));
    expectBadRequest(() => requireFiniteNumber({ messageId: "1" }, "messageId"));
    expectBadRequest(() => requireFiniteNumber({ messageId: Number.NaN }, "messageId"));
    expectBadRequest(() =>
      requireFiniteNumber({ messageId: Number.POSITIVE_INFINITY }, "messageId"),
    );

    expectBadRequest(() => requireEnum({ mode: "remote" }, "mode", ["local", "worktree"] as const));
    expectBadRequest(() => requireStringArray({ ids: "a" }, "ids"));
    expectBadRequest(() => requireStringArray({ ids: ["a", 2] }, "ids"));
    expectBadRequest(() => decodeWebWindowId(123));
    expectBadRequest(() => decodeJsonObject({ bad: Number.NaN }, "cfg"));
  });
});

describe("decodeModelRef", () => {
  it("accepts valid non-empty ModelRef objects", () => {
    expect(decodeModelRef({ providerId: "provider-a", name: "model-1" })).toEqual({
      providerId: "provider-a",
      name: "model-1",
    });
  });

  it("rejects malformed or empty ModelRef by default", () => {
    expectBadRequest(() => decodeModelRef(undefined), /modelRef/);
    expectBadRequest(() => decodeModelRef(null), /modelRef/);
    expectBadRequest(() => decodeModelRef("provider-a/model-1"), /modelRef/);
    expectBadRequest(() => decodeModelRef([]), /modelRef/);
    expectBadRequest(() => decodeModelRef({}), /modelRef\.providerId/);
    expectBadRequest(() => decodeModelRef({ providerId: "provider-a" }), /modelRef\.name/);
    expectBadRequest(
      () => decodeModelRef({ providerId: 123, name: "model-1" }),
      /modelRef\.providerId/,
    );
    expectBadRequest(
      () => decodeModelRef({ providerId: "provider-a", name: null }),
      /modelRef\.name/,
    );
    expectBadRequest(() => decodeModelRef({ providerId: "", name: "" }), /non-empty/);
    expectBadRequest(() => decodeModelRef({ providerId: "provider-a", name: "   " }), /non-empty/);
  });

  it("allows empty strings only when allowEmpty is explicitly enabled (e.g. emptyModelRef)", () => {
    expect(
      decodeModelRef({ providerId: "", name: "" }, "activeModel", { allowEmpty: true }),
    ).toEqual({ providerId: "", name: "" });
    expectBadRequest(
      () => decodeModelRef({ providerId: 1, name: "" }, "activeModel", { allowEmpty: true }),
      /activeModel\.providerId/,
    );
  });
});

describe("domain payload decoders", () => {
  it("decodes UpdateConfigRequest and never forwards legacy planMode, apiBase, or apiKey", () => {
    const decoded = decodeUpdateConfigRequest({
      activeModel: { providerId: "provider-a", name: "model-1" },
      apiBase: "http://127.0.0.1:8080/v1",
      apiKey: "sk-legacy-should-be-dropped",
      agentMode: "plan",
      planMode: true,
      translucency: "sidebar",
      serviceTier: null,
      webHost: { enabled: true, host: "127.0.0.1", port: 7788 },
      dreams: { enabled: false, debugMode: true },
      agents: { lsp: { enabled: true }, webFetch: { enabled: false } },
    });

    expect(decoded).toEqual({
      activeModel: { providerId: "provider-a", name: "model-1" },
      agentMode: "plan",
      translucency: "sidebar",
      serviceTier: null,
      webHost: { enabled: true, host: "127.0.0.1", port: 7788 },
      dreams: { enabled: false, debugMode: true },
      agents: { lsp: { enabled: true }, webFetch: { enabled: false } },
    });
    expect("planMode" in decoded).toBe(false);
    expect("apiBase" in decoded).toBe(false);
    expect("apiKey" in decoded).toBe(false);

    // Succeeds without legacy apiBase or apiKey
    expect(
      decodeUpdateConfigRequest({
        activeModel: { providerId: "", name: "" },
        uiLocale: "en-US",
      }),
    ).toEqual({
      activeModel: { providerId: "", name: "" },
      uiLocale: "en-US",
    });

    // Rejects bad fields
    expectBadRequest(() => decodeUpdateConfigRequest({}), /activeModel/);
    expectBadRequest(
      () =>
        decodeUpdateConfigRequest({
          activeModel: { providerId: "", name: "" },
          agentMode: "unsupported",
        }),
      /agentMode/,
    );
    expectBadRequest(
      () =>
        decodeUpdateConfigRequest({
          activeModel: { providerId: "", name: "" },
          webHost: { port: "7788" },
        }),
      /webHost\.port/,
    );
  });

  it("decodes approval decisions, question results, automation triggers, and client host", () => {
    expect(decodeApprovalDecision({ kind: "allow", remember: "session" })).toEqual({
      kind: "allow",
      remember: "session",
    });
    expect(decodeApprovalDecision({ kind: "deny", resultText: "no" })).toEqual({
      kind: "deny",
      resultText: "no",
    });
    expect(decodeApprovalDecision({ kind: "guidance", userMessage: "try again" })).toEqual({
      kind: "guidance",
      userMessage: "try again",
    });
    expectBadRequest(() => decodeApprovalDecision({ kind: "guidance" }), /userMessage/);
    expectBadRequest(() => decodeApprovalDecision({ kind: "other" }), /decision\.kind/);

    expect(
      decodeAskQuestionsResult({
        status: "answered",
        answers: [{ questionId: "q1", selectedOptionIds: ["opt-1"] }],
      }),
    ).toEqual({
      status: "answered",
      answers: [{ questionId: "q1", selectedOptionIds: ["opt-1"] }],
    });
    expectBadRequest(() => decodeAskQuestionsResult({ status: "bad" }));

    expect(
      decodeAutomationTrigger({ kind: "time", schedule: { kind: "daily", hour: 9, minute: 30 } }),
    ).toEqual({ kind: "time", schedule: { kind: "daily", hour: 9, minute: 30 } });
    expect(
      decodeAutomationTrigger({
        kind: "extension:demo/hook",
        config: { branch: "main" },
        label: "On push",
      }),
    ).toEqual({
      kind: "extension:demo/hook",
      config: { branch: "main" },
      label: "On push",
    });
    expectBadRequest(() =>
      decodeAutomationTrigger({
        kind: "time",
        schedule: { kind: "weekly", weekday: 9, hour: 0, minute: 0 },
      }),
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "daily", hour: 24, minute: 0 },
        }),
      /hour/,
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "daily", hour: -1, minute: 0 },
        }),
      /hour/,
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "daily", hour: 9.5, minute: 0 },
        }),
      /hour/,
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 60 },
        }),
      /minute/,
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "weekly", weekday: 1, hour: 9, minute: -1 },
        }),
      /minute/,
    );
    expectBadRequest(
      () =>
        decodeAutomationTrigger({
          kind: "time",
          schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 30.5 },
        }),
      /minute/,
    );
    expectBadRequest(() => decodeAutomationTrigger({ kind: "unknown" }));

    expect(decodeClientHost({ kind: "web", pageUrl: "http://127.0.0.1:7788/" })).toEqual({
      kind: "web",
      pageUrl: "http://127.0.0.1:7788/",
    });
    expectBadRequest(() => decodeClientHost({ kind: "native", pageUrl: "http://127.0.0.1/" }));
  });

  it("decodes chipNavigateMeta, extension setting values, and workspace tool tabs", () => {
    expect(decodeOptionalChipNavigateMeta({})).toEqual({});
    expect(decodeOptionalChipNavigateMeta({ chipNavigateMeta: [] })).toEqual({});
    expect(
      decodeOptionalChipNavigateMeta({
        chipNavigateMeta: [{ kind: "workspaceFile", isPlan: true }],
      }),
    ).toEqual({
      chipNavigateMeta: [{ kind: "workspaceFile", isPlan: true }],
    });
    expectBadRequest(() => decodeOptionalChipNavigateMeta({ chipNavigateMeta: "not-array" }));
    expectBadRequest(() =>
      decodeOptionalChipNavigateMeta({ chipNavigateMeta: [{ kind: "bogus" }] }),
    );

    expect(decodeExtensionSettingValues({ a: "x", b: true, c: 3, d: null })).toEqual({
      a: "x",
      b: true,
      c: 3,
      d: null,
    });
    expectBadRequest(() => decodeExtensionSettingValues({ bad: { nested: true } }));

    expect(
      decodeWorkspaceToolTabs([
        { id: "tab-1", kind: "built-in", builtInKind: "files", filesViewMode: "edit" },
        {
          id: "tab-2",
          kind: "extension",
          extensionId: "personal/demo",
          contributionId: "notes",
          instanceId: "inst-1",
          channelId: "ch-1",
          scope: { kind: "workspace", workspaceRoot: "/ws" },
        },
      ]),
    ).toHaveLength(2);
    expectBadRequest(() =>
      decodeWorkspaceToolTabs([{ id: "tab-1", kind: "built-in", builtInKind: "invalid" }]),
    );
  });

  it("decodes ProviderModelPreferencesPatch distinguishing omitted, set, and null clear", () => {
    expect(
      decodeProviderModelPreferencesPatch({
        effort: "high",
        serviceTier: null,
      }),
    ).toEqual({
      effort: "high",
      serviceTier: null,
    });

    expect(
      decodeProviderModelPreferencesPatch({
        effort: null,
        thinkingEnabled: false,
        mode: "deep",
        profile: null,
      }),
    ).toEqual({
      effort: null,
      thinkingEnabled: false,
      mode: "deep",
      profile: null,
    });

    const emptyPatch = decodeProviderModelPreferencesPatch({});
    expect(emptyPatch).toEqual({});
    expect("effort" in emptyPatch).toBe(false);
    expect("serviceTier" in emptyPatch).toBe(false);

    expectBadRequest(() => decodeProviderModelPreferencesPatch(null), /patch/);
    expectBadRequest(() => decodeProviderModelPreferencesPatch({ name: "model-1" }), /patch\.name/);
    expectBadRequest(
      () => decodeProviderModelPreferencesPatch({ effort: "bogus" }),
      /patch\.effort/,
    );
    expectBadRequest(
      () => decodeProviderModelPreferencesPatch({ serviceTier: "" }),
      /patch\.serviceTier/,
    );
    expectBadRequest(() => decodeProviderModelPreferencesPatch({ mode: "   " }), /patch\.mode/);
    expectBadRequest(
      () => decodeProviderModelPreferencesPatch({ thinkingEnabled: "true" }),
      /patch\.thinkingEnabled/,
    );
  });

  it("validates ModelProfileOverride fields and rejects preference keys in decodeProviderManualModelEntry", () => {
    const decoded = decodeProviderManualModelEntry({
      name: "demo-model",
      profile: {
        displayName: "Demo Model",
        capabilities: ["languageModel", "image"],
        contextLength: 128000,
        outputLimit: 8192,
        effort: { values: ["low", "high"], default: "high" },
        thinking: { switchable: true, defaultState: "on", blockedEfforts: ["none"] },
        serviceTiers: [{ id: "fast", displayName: "Fast", maxInputTokens: 64000 }],
        modes: ["standard"],
        applyPatch: true,
        dataPolicy: "standard",
        pricing: { inputPerTokenUsd: "0.000001" },
      },
    });
    expect(decoded.name).toBe("demo-model");
    expect(decoded.profile?.contextLength).toBe(128000);
    expect(decoded.profile?.applyPatch).toBe(true);

    expectBadRequest(
      () => decodeProviderManualModelEntry({ name: "m", effort: "high" }),
      /model\.effort/,
    );
    expectBadRequest(
      () => decodeProviderManualModelEntry({ name: "m", profile: { unknownField: true } }),
      /Unknown key/,
    );
    expectBadRequest(
      () => decodeProviderManualModelEntry({ name: "m", profile: { contextLength: -10 } }),
      /contextLength/,
    );
    expectBadRequest(
      () => decodeProviderManualModelEntry({ name: "m", profile: { capabilities: ["telepathy"] } }),
      /capabilities/,
    );
    expectBadRequest(
      () => decodeProviderManualModelEntry({ name: "m", profile: { thinking: {} } }),
      /thinking/,
    );
    expectBadRequest(
      () =>
        decodeProviderManualModelEntry({
          name: "m",
          profile: {
            pricing: {
              additionalPricing: JSON.parse('{"__proto__":"0.01"}') as unknown,
            },
          },
        }),
      /Forbidden key/,
    );
  });
});
