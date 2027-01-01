import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it, onTestFinished } from "vitest";

import { setLlmFetchTransportOverrideForTests } from "@spiritagent/agent-core";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderInspectedModelDto,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderModelsDescribeRequest,
  ProviderModelsListResponse,
  ProviderModelsRefreshResponse,
} from "@spiritagent/api/types";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";
import { resolveProviderCredentialSlot } from "@spiritagent/config/provider-credentials";
import type {
  ConnectFormField,
  ModelCapability,
  ProviderConfigSchema,
} from "@spiritagent/provider";
import {
  PROVIDER_AUTH_BEGIN,
  PROVIDER_AUTH_CANCEL,
  PROVIDER_AUTH_POLL,
  PROVIDER_CONNECT,
  PROVIDER_DISCONNECT,
  PROVIDER_LIST_CATALOG,
  PROVIDER_MANUAL_MODELS_ADD,
  PROVIDER_MODELS_DESCRIBE,
  PROVIDER_MODELS_LIST,
  PROVIDER_MODELS_REFRESH,
} from "@spiritagent/server";

import {
  buildManualModelProfileOverride,
  parseConnectFormFieldValue,
  resolveTextFieldValue,
  validateConnectFormField,
  validateModelName,
} from "../src/setup/provider-wizard.js";
import {
  runInteractiveProviderSetup,
  runTerminalAuthorizationFlow,
  type ProviderSetupRpcCaller,
  type SetupCheckboxChoice,
  type SetupPromptAdapter,
  type SetupSelectChoice,
} from "../src/setup/run-interactive-setup.js";
import { runProviderSetup } from "../src/setup/run-setup.js";
import { createDaemonTestFixture } from "./fixtures/daemon-fixture.js";

interface ScriptedStep {
  kind: "input" | "password" | "select" | "checkbox" | "confirm";
  rejectWith?: Error;
  expectedDefault?: string;
  answer?: unknown;
  assertChoices?: (
    choices: ReadonlyArray<{ name: string; value: string; checked?: boolean }>,
  ) => void;
}

function createScriptedPrompts(steps: ScriptedStep[]): {
  prompts: SetupPromptAdapter;
  assertExhausted(): void;
} {
  const queue = [...steps];

  const next = (kind: ScriptedStep["kind"], message: string): ScriptedStep => {
    const step = queue.shift();
    assert.ok(step, `Unexpected ${kind} prompt "${message}" (script exhausted).`);
    assert.equal(step.kind, kind, `Expected ${step.kind} prompt, got ${kind} prompt "${message}".`);
    if (step.rejectWith) throw step.rejectWith;
    return step;
  };

  const prompts: SetupPromptAdapter = {
    async input(options) {
      const step = next("input", options.message);
      const answer = String(step.answer);
      if (options.validate) {
        assert.equal(
          options.validate(answer),
          true,
          `Scripted input "${answer}" failed validation for "${options.message}".`,
        );
      }
      return answer;
    },
    async password(options) {
      const step = next("password", options.message);
      const answer = String(step.answer);
      if (options.validate) {
        assert.equal(
          options.validate(answer),
          true,
          `Scripted password failed validation for "${options.message}".`,
        );
      }
      return answer;
    },
    async select<T extends string>(options: {
      message: string;
      choices: ReadonlyArray<SetupSelectChoice<T>>;
      default?: T;
    }) {
      const step = next("select", options.message);
      step.assertChoices?.(options.choices);
      if (step.expectedDefault !== undefined) {
        assert.equal(
          options.default,
          step.expectedDefault,
          `Expected default "${step.expectedDefault}" for "${options.message}".`,
        );
      }
      const answer = String(step.answer) as T;
      assert.ok(
        options.choices.some((choice) => choice.value === answer),
        `Scripted select value "${answer}" is not in choices for "${options.message}".`,
      );
      return answer;
    },
    async checkbox<T extends string>(options: {
      message: string;
      choices: ReadonlyArray<SetupCheckboxChoice<T>>;
      validate?: (choices: ReadonlyArray<{ value: T }>) => boolean | string;
    }) {
      const step = next("checkbox", options.message);
      step.assertChoices?.(options.choices);
      const answers = (step.answer as string[]).map((v) => v as T);
      if (options.validate) {
        assert.equal(
          options.validate(answers.map((value) => ({ value }))),
          true,
          `Scripted checkbox failed validation for "${options.message}".`,
        );
      }
      return answers;
    },
    async confirm(options) {
      const step = next("confirm", options.message);
      return Boolean(step.answer);
    },
  };

  return {
    prompts,
    assertExhausted() {
      assert.equal(queue.length, 0, `Unconsumed scripted prompt steps: ${JSON.stringify(queue)}`);
    },
  };
}

describe("ACP provider-wizard pure field helpers", () => {
  it("validates URL schemes, numeric limits, file-backed text and model names", () => {
    const schema: ProviderConfigSchema = {
      type: "object",
      properties: {
        baseUrl: { type: "string", format: "uri" },
        retries: { type: "integer", minimum: 1, maximum: 5 },
        cert: { type: "string", minLength: 5 },
      },
    };

    const urlField: ConnectFormField = {
      key: "baseUrl",
      kind: "url",
      target: "config",
      label: "Base URL",
      required: true,
    };
    assert.ok(validateConnectFormField(urlField, "ftp://bad.invalid", schema));
    assert.equal(
      validateConnectFormField(urlField, "https://api.example.invalid/v1", schema),
      undefined,
    );

    const numField: ConnectFormField = {
      key: "retries",
      kind: "number",
      target: "config",
      label: "Retries",
      required: true,
    };
    assert.ok(validateConnectFormField(numField, "1.5", schema));
    assert.ok(validateConnectFormField(numField, "9", schema));
    assert.equal(validateConnectFormField(numField, "3", schema), undefined);
    assert.equal(parseConnectFormFieldValue(numField, "3"), 3);

    const textField: ConnectFormField = {
      key: "cert",
      kind: "text",
      target: "config",
      label: "Certificate",
      required: true,
    };
    const fileResult = resolveTextFieldValue("@/etc/cert.pem", {
      readFileText: (p) => `PEM:${p}`,
    });
    assert.deepEqual(fileResult, { ok: true, value: "PEM:/etc/cert.pem" });
    assert.equal(
      validateConnectFormField(textField, "@/etc/cert.pem", schema, {
        readFileText: () => "LONG-CERT-CONTENT",
      }),
      undefined,
    );

    assert.ok(validateModelName("   "));
    assert.equal(validateModelName("model-a"), undefined);
  });

  it("preserves non-capability describeModel metadata in manual profile overrides", () => {
    const override = buildManualModelProfileOverride(
      ["languageModel", "image"] as ModelCapability[],
      {
        name: "synth-pro",
        displayName: "Synth Pro",
        capabilities: ["languageModel"],
        contextLength: 128_000,
        outputLimit: 8_192,
        applyPatch: true,
      },
    );
    assert.deepEqual(override.capabilities, ["languageModel", "image"]);
    assert.equal(override.displayName, "Synth Pro");
    assert.equal(override.contextLength, 128_000);
    assert.equal(override.outputLimit, 8_192);
    assert.equal(override.applyPatch, true);
  });
});

function catalogInspectedModel(
  name: string,
  displayName: string,
  capabilities: ModelCapability[],
): ProviderInspectedModelDto {
  return {
    name,
    inCatalog: true,
    isManual: false,
    profile: {
      name,
      displayName,
      capabilities,
      source: "catalog",
    },
    profileSource: "catalog",
  };
}

describe("ACP runInteractiveProviderSetup over Daemon RPC", () => {
  it.each([true, false])("requires an explicit installation decision (%s)", async (answer) => {
    const { prompts, assertExhausted } = createScriptedPrompts([{ kind: "confirm", answer }]);
    const identity = { extensionId: "built-in/studio", providerId: "studio" };
    const session = { ...identity, sessionId: "install", instanceId: "studio" };
    const methods: string[] = [];
    const result = runTerminalAuthorizationFlow({
      ...identity,
      config: {},
      prompts,
      writeLine: () => {},
      openBrowser: () => false,
      rpc: {
        async call<Result>(method: string, params?: unknown): Promise<Result> {
          methods.push(method);
          if (method === PROVIDER_AUTH_BEGIN)
            return {
              ...session,
              status: "running",
              step: {
                type: "install-required",
                requestId: "one",
                name: "Model CLI",
                command: "model",
              },
            } as Result;
          if (method === PROVIDER_AUTH_CANCEL) return { ok: true } as Result;
          assert.deepEqual(params, { sessionId: "install", advance: true, confirmInstall: "one" });
          return {
            ...session,
            status: "completed",
            step: { type: "completed", credentialSlots: [] },
          } as Result;
        },
      },
    });
    if (answer) await result;
    else await assert.rejects(result, /cancelled/);
    assert.deepEqual(methods, [
      PROVIDER_AUTH_BEGIN,
      answer ? PROVIDER_AUTH_POLL : PROVIDER_AUTH_CANCEL,
    ]);
    assertExhausted();
  });

  it("prompts for a masked code only when requested and keeps it out of terminal output", async () => {
    const { prompts, assertExhausted } = createScriptedPrompts([
      { kind: "password", answer: "masked-code" },
    ]);
    const opened: string[] = [];
    const output: string[] = [];
    const identity = { extensionId: "built-in/studio", providerId: "studio" };
    const session = { ...identity, instanceId: "studio", sessionId: "auth_1" };
    const url = "https://auth.example.invalid/login";
    let polls = 0;
    const result = await runTerminalAuthorizationFlow({
      ...identity,
      config: {},
      prompts,
      writeLine: (line) => output.push(line),
      openBrowser: (link) => {
        opened.push(link);
        return true;
      },
      rpc: {
        async call<Result>(method: string, params?: unknown): Promise<Result> {
          if (method === PROVIDER_AUTH_BEGIN) {
            return {
              ...session,
              status: "running",
              step: { type: "waiting" },
            } satisfies ProviderAuthBeginResponse as Result;
          }
          assert.equal(method, PROVIDER_AUTH_POLL);
          const expected = { sessionId: session.sessionId, advance: true };
          if (++polls === 1) {
            assert.deepEqual(params, expected);
            return {
              ...session,
              status: "running",
              step: { type: "authorization-code", url },
            } satisfies ProviderAuthPollResponse as Result;
          }
          assert.deepEqual(params, { ...expected, authorizationCode: "masked-code" });
          return {
            ...session,
            status: "completed",
            step: { type: "completed", credentialSlots: [] },
          } satisfies ProviderAuthPollResponse as Result;
        },
      },
    });
    assertExhausted();
    assert.deepEqual(opened, [url]);
    assert.equal(polls, 2);
    assert.deepEqual(result, { instanceId: session.instanceId, writtenCredentialSlots: [] });
    assert.doesNotMatch(output.join(" "), /masked-code/);
  });

  it("drives connectForm visibleWhen, env hints, OAuth open-url + device-code, and selects active catalog model without persisting catalog models into config", async () => {
    const oauthContribution: ProviderContributionSummaryDto = {
      extensionId: "built-in/synth-oauth",
      providerId: "synth-oauth",
      displayName: "Synth OAuth",
      defaultDisplayName: "Synth OAuth",
      iconMonochrome: false,
      featured: true,
      capabilities: ["chat", "catalog"],
      models: { catalog: true, manual: true },
      credentialSlots: [
        { key: "apiKey", required: false, envHint: "SYNTH_API_KEY" },
        { key: "oauthToken", required: true },
      ],
      configSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["cloud", "enterprise"] },
          endpoint: { type: "string" },
        },
      },
      connectForm: {
        fields: [
          {
            key: "mode",
            kind: "select",
            target: "config",
            label: "Mode",
            required: true,
            options: [
              { value: "cloud", label: "Cloud" },
              { value: "enterprise", label: "Enterprise" },
            ],
          },
          {
            key: "endpoint",
            kind: "url",
            target: "config",
            label: "Enterprise Endpoint",
            required: true,
            visibleWhen: { field: "mode", equals: "enterprise" },
          },
          {
            key: "apiKey",
            kind: "secret",
            target: "credential",
            label: "API Key",
            required: false,
            envHint: "SYNTH_API_KEY",
          },
        ],
      },
      authorization: "oauth-pkce",
      catalogTtlMs: 60_000,
    };

    const calls: Array<{ method: string; params: unknown }> = [];
    let pollStep = 0;
    const rpc: ProviderSetupRpcCaller = {
      async call<Result>(method: string, params?: unknown): Promise<Result> {
        calls.push({ method, params });
        switch (method) {
          case PROVIDER_LIST_CATALOG:
            return { items: [oauthContribution] } as Result;
          case PROVIDER_AUTH_BEGIN: {
            const req = params as ProviderAuthBeginRequest;
            assert.equal(req.loopbackAvailable, true);
            return {
              sessionId: "auth_1",
              instanceId: "synth-oauth",
              status: "running",
              step: { type: "open-url", url: "https://auth.example.invalid/login" },
            } satisfies ProviderAuthBeginResponse as Result;
          }
          case PROVIDER_AUTH_POLL: {
            pollStep += 1;
            if (pollStep === 1) {
              return {
                sessionId: "auth_1",
                extensionId: oauthContribution.extensionId,
                providerId: oauthContribution.providerId,
                instanceId: "synth-oauth",
                status: "running",
                step: {
                  type: "device-code",
                  verificationUrl: "https://auth.example.invalid/device",
                  userCode: "ABCD-1234",
                  expiresInSeconds: 300,
                },
              } satisfies ProviderAuthPollResponse as Result;
            }
            return {
              sessionId: "auth_1",
              extensionId: oauthContribution.extensionId,
              providerId: oauthContribution.providerId,
              instanceId: "synth-oauth",
              status: "completed",
              step: {
                type: "completed",
                accountLabel: "dev@example.invalid",
                credentialSlots: ["oauthToken"],
                configPatch: { tenantId: "t-1" },
              },
              configPatch: { tenantId: "t-1" },
            } satisfies ProviderAuthPollResponse as Result;
          }
          case PROVIDER_CONNECT: {
            const req = params as ProviderConnectRequest;
            return {
              instance: {
                id: req.instanceId ?? "synth-oauth",
                extensionId: req.extensionId,
                provider: req.providerId,
                config: req.config ?? {},
                ...(req.manualModels ? { manualModels: req.manualModels } : {}),
              },
              ...(req.setActiveModel && typeof req.setActiveModel === "object"
                ? { activeModel: req.setActiveModel }
                : {}),
            } satisfies ProviderConnectResponse as Result;
          }
          case PROVIDER_MODELS_LIST:
            return {
              instanceId: "synth-oauth",
              models: [],
              catalog: { state: "empty", refreshing: false },
            } satisfies ProviderModelsListResponse as Result;
          case PROVIDER_MODELS_REFRESH:
            return {
              instanceId: "synth-oauth",
              models: [
                catalogInspectedModel("img-gen-1", "Image Gen One", ["imageGeneration"]),
                catalogInspectedModel("cat-1", "Catalog One", ["languageModel"]),
                catalogInspectedModel("cat-3", "alpha", ["languageModel"]),
                catalogInspectedModel("cat-2", "Alpha", ["languageModel"]),
              ],
              catalog: { state: "ready", refreshing: false },
            } satisfies ProviderModelsRefreshResponse as Result;
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
    };

    const openedUrls: string[] = [];
    const lines: string[] = [];
    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/synth-oauth\0synth-oauth" },
      { kind: "select", answer: "enterprise" },
      { kind: "input", answer: "https://ent.example.invalid/v1" },
      { kind: "select", answer: "env" },
      { kind: "input", answer: "MY_CUSTOM_KEY" },
      {
        kind: "select",
        expectedDefault: "cat-1",
        answer: "cat-2",
        assertChoices: (choices) => {
          assert.deepEqual(
            choices.map((c) => c.value),
            ["cat-2", "cat-3", "cat-1"],
          );
        },
      },
    ]);

    const result = await runInteractiveProviderSetup({
      rpc,
      prompts: scripted.prompts,
      openBrowser: (url) => {
        openedUrls.push(url);
        return true;
      },
      writeLine: (line) => lines.push(line),
    });

    scripted.assertExhausted();
    assert.deepEqual(openedUrls, ["https://auth.example.invalid/login"]);
    assert.ok(lines.some((line) => line.includes("ABCD-1234")));
    assert.ok(lines.some((line) => line.includes("dev@example.invalid")));
    assert.deepEqual(result.activeModel, { providerId: "synth-oauth", name: "cat-2" });
    assert.deepEqual(
      result.models?.map((model) => model.name),
      ["img-gen-1", "cat-1", "cat-3", "cat-2"],
    );
    assert.equal(
      calls.some((c) => c.method === PROVIDER_MODELS_DESCRIBE),
      false,
    );
    assert.equal(
      calls.some((c) => c.method === PROVIDER_MANUAL_MODELS_ADD),
      false,
    );

    const connectCalls = calls
      .filter((c) => c.method === PROVIDER_CONNECT)
      .map((c) => c.params as ProviderConnectRequest);
    assert.equal(connectCalls.length, 2);
    assert.equal(connectCalls[0]!.primeCatalog, true);
    assert.equal(connectCalls[0]!.setActiveModel, true);
    assert.equal(connectCalls[0]!.manualModels, undefined);

    const finalConnect = connectCalls[1]!;
    assert.equal(finalConnect.skipTestConnection, true);
    assert.equal(finalConnect.primeCatalog, false);
    assert.equal(finalConnect.config?.["tenantId"], "t-1");
    assert.deepEqual(finalConnect.credentialChannels, { apiKey: { env: "MY_CUSTOM_KEY" } });
    assert.deepEqual(finalConnect.setActiveModel, { providerId: "synth-oauth", name: "cat-2" });
    assert.equal(finalConnect.manualModels, undefined);
  });

  it("auto-selects a single discovered catalog model without reconnecting when initial connect already activated it", async () => {
    const contribution: ProviderContributionSummaryDto = {
      extensionId: "built-in/synth-single",
      providerId: "synth-single",
      displayName: "Synth Single",
      defaultDisplayName: "Synth Single",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat", "catalog"],
      models: { catalog: true, manual: true },
      credentialSlots: [],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    };

    const calls: Array<{ method: string; params: unknown }> = [];
    const rpc: ProviderSetupRpcCaller = {
      async call<Result>(method: string, params?: unknown): Promise<Result> {
        calls.push({ method, params });
        switch (method) {
          case PROVIDER_LIST_CATALOG:
            return { items: [contribution] } as Result;
          case PROVIDER_CONNECT: {
            const req = params as ProviderConnectRequest;
            return {
              instance: {
                id: req.instanceId ?? "synth-single",
                extensionId: req.extensionId,
                provider: req.providerId,
                config: req.config ?? {},
              },
              ...(req.setActiveModel === true
                ? { activeModel: { providerId: "synth-single", name: "solo-1" } }
                : req.setActiveModel && typeof req.setActiveModel === "object"
                  ? { activeModel: req.setActiveModel }
                  : {}),
            } satisfies ProviderConnectResponse as Result;
          }
          case PROVIDER_MODELS_LIST:
            return {
              instanceId: "synth-single",
              models: [catalogInspectedModel("solo-1", "Solo Model", ["languageModel"])],
              catalog: { state: "ready", refreshing: false },
            } satisfies ProviderModelsListResponse as Result;
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
    };

    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/synth-single\0synth-single" },
    ]);

    const result = await runInteractiveProviderSetup({
      rpc,
      prompts: scripted.prompts,
      writeLine: () => {},
    });

    scripted.assertExhausted();
    assert.deepEqual(result.activeModel, { providerId: "synth-single", name: "solo-1" });
    const connectCalls = calls.filter((c) => c.method === PROVIDER_CONNECT);
    assert.equal(connectCalls.length, 1);
    assert.equal((connectCalls[0]!.params as ProviderConnectRequest).manualModels, undefined);
  });

  it("falls back to manual model entry via provider.manualModels.add when catalog returns no models on a manual-capable provider", async () => {
    const contribution: ProviderContributionSummaryDto = {
      extensionId: "built-in/synth-empty-catalog",
      providerId: "synth-empty-catalog",
      displayName: "Synth Empty Catalog",
      defaultDisplayName: "Synth Empty Catalog",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat", "catalog"],
      modelCapabilities: [
        {
          id: "illustration",
          extensionId: "built-in/illustrator",
          displayName: "Draw Illustration",
          description: "Draw an illustration from text",
          tool: { server: "illustrator", name: "draw" },
          output: "image",
          headlines: { "en-US": { default: "Draw Illustration" } },
        },
      ],
      models: { catalog: true, manual: true },
      credentialSlots: [],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    };

    const calls: Array<{ method: string; params: unknown }> = [];
    const rpc: ProviderSetupRpcCaller = {
      async call<Result>(method: string, params?: unknown): Promise<Result> {
        calls.push({ method, params });
        switch (method) {
          case PROVIDER_LIST_CATALOG:
            return { items: [contribution] } as Result;
          case PROVIDER_CONNECT: {
            const req = params as ProviderConnectRequest;
            return {
              instance: {
                id: req.instanceId ?? "synth-empty-catalog",
                extensionId: req.extensionId,
                provider: req.providerId,
                config: req.config ?? {},
              },
            } satisfies ProviderConnectResponse as Result;
          }
          case PROVIDER_MODELS_LIST:
            return {
              instanceId: "synth-empty-catalog",
              models: [],
              catalog: { state: "empty", refreshing: false },
            } satisfies ProviderModelsListResponse as Result;
          case PROVIDER_MODELS_REFRESH:
            return {
              instanceId: "synth-empty-catalog",
              models: [],
              catalog: { state: "empty", refreshing: false },
            } satisfies ProviderModelsRefreshResponse as Result;
          case PROVIDER_MODELS_DESCRIBE: {
            const req = params as ProviderModelsDescribeRequest;
            return {
              profile: {
                name: req.modelName,
                displayName: "Manual Hint",
                capabilities: ["languageModel", "image"],
                contextLength: 64_000,
              },
            } as Result;
          }
          case PROVIDER_MANUAL_MODELS_ADD: {
            const req = params as ProviderManualModelsAddRequest;
            return {
              instance: {
                id: req.instanceId,
                extensionId: contribution.extensionId,
                provider: contribution.providerId,
                config: {},
                manualModels: req.models,
              },
              added: req.models.map((m) => m.name),
            } satisfies ProviderManualModelsAddResponse as Result;
          }
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
    };

    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/synth-empty-catalog\0synth-empty-catalog" },
      { kind: "input", answer: "manual-1" },
      {
        kind: "checkbox",
        answer: ["languageModel", "image", "illustration"],
        assertChoices: (choices) => {
          assert.equal(choices.find((c) => c.value === "image")?.checked, true);
          assert.match(
            choices.find((c) => c.value === "illustration")?.name ?? "",
            /Draw Illustration/,
          );
        },
      },
      { kind: "confirm", answer: true },
      { kind: "input", answer: "manual-2" },
      { kind: "checkbox", answer: ["languageModel"] },
      { kind: "confirm", answer: false },
      {
        kind: "select",
        expectedDefault: "manual-1",
        answer: "manual-2",
      },
    ]);

    const result = await runInteractiveProviderSetup({
      rpc,
      prompts: scripted.prompts,
      writeLine: () => {},
    });

    scripted.assertExhausted();
    assert.deepEqual(result.activeModel, { providerId: "synth-empty-catalog", name: "manual-2" });

    assert.equal(calls.filter((c) => c.method === PROVIDER_CONNECT).length, 1);
    const addCall = calls.find((c) => c.method === PROVIDER_MANUAL_MODELS_ADD)!
      .params as ProviderManualModelsAddRequest;
    assert.equal(addCall.instanceId, "synth-empty-catalog");
    assert.deepEqual(addCall.models[0]?.profile?.capabilities, [
      "languageModel",
      "image",
      "illustration",
    ]);
    assert.deepEqual(addCall.setActiveModel, {
      providerId: "synth-empty-catalog",
      name: "manual-2",
    });
    assert.equal(addCall.models.find((m) => m.name === "manual-1")?.profile?.contextLength, 64_000);
    assert.deepEqual(
      addCall.models.map((m) => m.name),
      ["manual-1", "manual-2"],
    );
  });

  it("finishes cleanly without adding manual models when a catalog-only provider returns 0 models", async () => {
    const contribution: ProviderContributionSummaryDto = {
      extensionId: "built-in/synth-catalog-only",
      providerId: "synth-catalog-only",
      displayName: "Synth Catalog Only",
      defaultDisplayName: "Synth Catalog Only",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat", "catalog"],
      models: { catalog: true, manual: false },
      credentialSlots: [],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    };

    const calls: Array<{ method: string; params: unknown }> = [];
    const rpc: ProviderSetupRpcCaller = {
      async call<Result>(method: string, params?: unknown): Promise<Result> {
        calls.push({ method, params });
        switch (method) {
          case PROVIDER_LIST_CATALOG:
            return { items: [contribution] } as Result;
          case PROVIDER_CONNECT: {
            const req = params as ProviderConnectRequest;
            return {
              instance: {
                id: req.instanceId ?? "synth-catalog-only",
                extensionId: req.extensionId,
                provider: req.providerId,
                config: req.config ?? {},
              },
            } satisfies ProviderConnectResponse as Result;
          }
          case PROVIDER_MODELS_LIST:
            return {
              instanceId: "synth-catalog-only",
              models: [],
              catalog: { state: "empty", refreshing: false },
            } satisfies ProviderModelsListResponse as Result;
          case PROVIDER_MODELS_REFRESH:
            return {
              instanceId: "synth-catalog-only",
              models: [],
              catalog: { state: "empty", refreshing: false },
            } satisfies ProviderModelsRefreshResponse as Result;
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
    };

    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/synth-catalog-only\0synth-catalog-only" },
    ]);

    const result = await runInteractiveProviderSetup({
      rpc,
      prompts: scripted.prompts,
      writeLine: () => {},
    });

    scripted.assertExhausted();
    assert.equal(result.activeModel, undefined);
    assert.equal(result.instance.id, "synth-catalog-only");
    assert.equal(
      calls.some((c) => c.method === PROVIDER_MANUAL_MODELS_ADD),
      false,
    );
    assert.equal(calls.filter((c) => c.method === PROVIDER_CONNECT).length, 1);
  });

  it("rolls back persisted instance via provider.disconnect when setup is cancelled after connect", async () => {
    const contribution: ProviderContributionSummaryDto = {
      extensionId: "built-in/custom",
      providerId: "custom",
      displayName: "Custom",
      defaultDisplayName: "Custom",
      iconMonochrome: false,
      featured: false,
      capabilities: ["chat"],
      models: { catalog: false, manual: true },
      credentialSlots: [{ key: "apiKey", required: false }],
      connectForm: { fields: [] },
      catalogTtlMs: 60_000,
    };

    const disconnected: ProviderDisconnectRequest[] = [];
    const rpc: ProviderSetupRpcCaller = {
      async call<Result>(method: string, params?: unknown): Promise<Result> {
        switch (method) {
          case PROVIDER_LIST_CATALOG:
            return { items: [contribution] } as Result;
          case PROVIDER_CONNECT:
            return {
              instance: {
                id: "custom",
                extensionId: "built-in/custom",
                provider: "custom",
                config: {},
              },
            } satisfies ProviderConnectResponse as Result;
          case PROVIDER_MODELS_DESCRIBE:
            return {} as Result;
          case PROVIDER_DISCONNECT:
            disconnected.push(params as ProviderDisconnectRequest);
            return {
              removed: {
                id: "custom",
                extensionId: "built-in/custom",
                provider: "custom",
                config: {},
              },
              activeModelCleared: false,
              deletedCredentialSlots: [],
            } as Result;
          case PROVIDER_AUTH_CANCEL:
            return { ok: true } as Result;
          default:
            throw new Error(`Unexpected RPC: ${method}`);
        }
      },
    };

    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/custom\0custom" },
      { kind: "input", rejectWith: new Error("Setup cancelled.") },
    ]);

    await assert.rejects(
      () =>
        runInteractiveProviderSetup({
          rpc,
          prompts: scripted.prompts,
          writeLine: () => {},
        }),
      /Setup cancelled/,
    );
    scripted.assertExhausted();
    assert.deepEqual(disconnected, [{ instanceId: "custom" }]);
  });

  it("completes end-to-end runProviderSetup against a real Spirit Server daemon", async () => {
    const passwords = new Map<string, string>();
    const key = (service: string, account: string) => `${service}\0${account}`;
    setKeyringStoreForTests({
      getPassword: (service, account) => passwords.get(key(service, account)),
      setPassword: (service, account, password) => {
        passwords.set(key(service, account), password);
      },
      deletePassword: (service, account) => {
        passwords.delete(key(service, account));
      },
    });
    onTestFinished(() => setKeyringStoreForTests(undefined));
    setLlmFetchTransportOverrideForTests(
      async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    onTestFinished(() => setLlmFetchTransportOverrideForTests(undefined));
    const fixture = await createDaemonTestFixture({ configJson: null });
    onTestFinished(() => fixture.dispose());
    const daemon = fixture.createConnection("setup-e2e");

    const scripted = createScriptedPrompts([
      { kind: "select", answer: "built-in/custom\0custom" },
      { kind: "select", answer: "chat-completions" },
      { kind: "input", answer: "https://fixture.invalid/v1" },
      { kind: "password", answer: "secret-e2e-key" },
      { kind: "input", answer: "e2e-model" },
      { kind: "checkbox", answer: ["languageModel"] },
      { kind: "confirm", answer: false },
    ]);

    const result = await runProviderSetup({
      spiritDataDir: fixture.config.spiritDataDir,
      rpc: daemon,
      prompts: scripted.prompts,
      writeLine: () => {},
    });

    scripted.assertExhausted();
    assert.equal(result.activeModel?.name, "e2e-model");
    assert.equal(resolveProviderCredentialSlot(result.instance.id, "apiKey"), "secret-e2e-key");

    const savedConfig = JSON.parse(
      await readFile(path.join(fixture.config.spiritDataDir, "config.json"), "utf8"),
    ) as {
      activeModel?: { providerId: string; name: string };
      providers: Array<{ id: string; manualModels?: Array<{ name: string }> }>;
    };
    assert.deepEqual(savedConfig.activeModel, result.activeModel);
    const savedProvider = savedConfig.providers.find((p) => p.id === result.instance.id);
    assert.ok(savedProvider);
    assert.deepEqual(
      savedProvider.manualModels?.map((m) => m.name),
      ["e2e-model"],
    );
  });
});
