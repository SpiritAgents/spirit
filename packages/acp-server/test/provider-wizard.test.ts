import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import { setKeyringStoreForTests, type KeyringStore } from "@spiritagent/config/credentials";
import {
  PROVIDER_KEYRING_SERVICE,
  providerUnifiedSlotAccount,
} from "@spiritagent/config/provider-credentials";
import type { HostExtensionConnectFormField } from "@spiritagent/extensions";
import type { ModelCapability, ProviderConfigSchema } from "@spiritagent/provider";
import { ProviderModelArchive, readExtensionSpiritConfig } from "@spiritagent/provider-host";

import {
  canCreateSessionAsync,
  createInitialAuthStateAsync,
  hasResolvableCredentialsAsync,
} from "../src/auth/session-auth.js";
import { createAcpRuntime } from "../src/runtime-factory.js";
import {
  buildManualModelProfileOverride,
  parseConnectFormFieldValue,
  resolveTextFieldValue,
  validateConnectFormField,
  validateModelName,
} from "../src/setup/provider-wizard.js";
import {
  runInteractiveProviderSetup,
  type SetupCheckboxChoice,
  type SetupPromptAdapter,
  type SetupSelectChoice,
} from "../src/setup/run-interactive-setup.js";
import { runProviderSetup } from "../src/setup/run-setup.js";
import { createEmbeddedAcpProviderHost } from "../src/provider-host.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  setKeyringStoreForTests(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createMemoryKeyringStore(): { store: KeyringStore; data: Map<string, string> } {
  const data = new Map<string, string>();
  const key = (service: string, account: string) => `${service}\0${account}`;
  return {
    data,
    store: {
      getPassword: (service, account) => data.get(key(service, account)),
      setPassword: (service, account, password) => {
        data.set(key(service, account), password);
      },
      deletePassword: (service, account) => {
        data.delete(key(service, account));
      },
    },
  };
}

interface ScriptedStep {
  kind: "input" | "password" | "select" | "checkbox" | "confirm";
  match?: RegExp;
  /** Optional invalid inputs tested against the prompt's `validate` callback before returning `answer`. */
  rejectInputs?: unknown[];
  answer: unknown;
  assertChoices?: (
    choices: ReadonlyArray<{ name: string; value: string; checked?: boolean }>,
  ) => void;
}

function createScriptedPrompts(steps: ScriptedStep[]): {
  prompts: SetupPromptAdapter;
  seenMessages: string[];
  assertExhausted(): void;
} {
  const queue = [...steps];
  const seenMessages: string[] = [];

  const next = (kind: ScriptedStep["kind"], message: string): ScriptedStep => {
    seenMessages.push(`${kind}:${message}`);
    const step = queue.shift();
    assert.ok(step, `Unexpected ${kind} prompt "${message}" (script exhausted).`);
    assert.equal(step.kind, kind, `Expected ${step.kind} prompt, got ${kind} prompt "${message}".`);
    if (step.match) {
      assert.match(message, step.match);
    }
    return step;
  };

  const prompts: SetupPromptAdapter = {
    async input(options) {
      const step = next("input", options.message);
      if (step.rejectInputs) {
        assert.ok(options.validate, `Expected validate callback on input "${options.message}".`);
        for (const bad of step.rejectInputs) {
          const verdict = options.validate(String(bad));
          assert.notEqual(
            verdict,
            true,
            `Expected input "${String(bad)}" to be rejected for "${options.message}".`,
          );
        }
      }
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
      if (step.rejectInputs) {
        assert.ok(options.validate, `Expected validate callback on password "${options.message}".`);
        for (const bad of step.rejectInputs) {
          const verdict = options.validate(String(bad));
          assert.notEqual(
            verdict,
            true,
            `Expected password "${String(bad)}" to be rejected for "${options.message}".`,
          );
        }
      }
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
      const answer = step.answer as T;
      assert.ok(
        options.choices.some((choice) => choice.value === answer),
        `Scripted select value "${answer}" is not among choices for "${options.message}": ${options.choices.map((c) => c.value).join(", ")}`,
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
      if (step.rejectInputs) {
        assert.ok(options.validate, `Expected validate callback on checkbox "${options.message}".`);
        for (const bad of step.rejectInputs) {
          const badValues = (bad as T[]).map((value) => ({ value }));
          const verdict = options.validate(badValues);
          assert.notEqual(verdict, true);
        }
      }
      const answer = step.answer as T[];
      if (options.validate) {
        assert.equal(
          options.validate(answer.map((value) => ({ value }))),
          true,
          `Scripted checkbox failed validation for "${options.message}".`,
        );
      }
      return answer;
    },
    async confirm(options) {
      const step = next("confirm", options.message);
      return Boolean(step.answer);
    },
  };

  return {
    prompts,
    seenMessages,
    assertExhausted() {
      assert.equal(
        queue.length,
        0,
        `Unconsumed scripted prompt steps: ${queue.map((s) => s.kind).join(", ")}`,
      );
    },
  };
}

/**
 * Writes a synthetic provider extension with configurable connectForm, catalog/manual modes,
 * and optional headless authorization (`open-url` or `device-code`). Contains zero vendor names.
 */
async function writeSyntheticProviderExtension(
  dir: string,
  spec: {
    name: string;
    providerId: string;
    displayName: string;
    catalog?: boolean;
    manual?: boolean;
    authorizationMode?: "open-url" | "device-code" | "failed";
    fullForm?: boolean;
  },
): Promise<void> {
  await mkdir(path.join(dir, ".spirit"), { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: spec.name, version: "1.0.0", main: "index.mjs" }, null, 2),
    "utf8",
  );

  const capabilities: string[] = ["chat"];
  if (spec.catalog) {
    capabilities.push("catalog");
  }

  const fullFormFields = [
    {
      key: "mode",
      kind: "select",
      target: "config",
      label: { message: "form.mode" },
      required: true,
      default: "standard",
      options: [
        { value: "standard", label: { message: "form.modeStandard" } },
        { value: "enterprise", label: { message: "form.modeEnterprise" } },
        { value: "local", label: { message: "form.modeLocal" } },
      ],
    },
    {
      key: "region",
      kind: "string",
      target: "config",
      label: { message: "form.region" },
      required: true,
      visibleWhen: { field: "mode", in: ["standard", "enterprise"] },
    },
    {
      key: "tenantId",
      kind: "string",
      target: "config",
      label: { message: "form.tenantId" },
      required: true,
      visibleWhen: { field: "mode", equals: "enterprise" },
    },
    {
      key: "endpoint",
      kind: "url",
      target: "config",
      label: { message: "form.endpoint" },
      required: true,
      default: "https://synth.internal/v1",
    },
    {
      key: "maxRetries",
      kind: "number",
      target: "config",
      label: { message: "form.maxRetries" },
      required: false,
      default: 2,
    },
    {
      key: "strictTls",
      kind: "boolean",
      target: "config",
      label: { message: "form.strictTls" },
      required: false,
      default: true,
    },
    {
      key: "extraPem",
      kind: "text",
      target: "config",
      label: { message: "form.extraPem" },
      required: false,
    },
    {
      key: "apiKey",
      kind: "secret",
      target: "credential",
      label: { message: "form.apiKey" },
      required: true,
      envHint: "SYNTH_ENGINE_TOKEN",
    },
  ];

  const simpleFormFields = spec.authorizationMode
    ? [
        {
          key: "enableTools",
          kind: "boolean",
          target: "config",
          label: { message: "form.enableTools" },
          required: false,
          default: true,
        },
      ]
    : [
        {
          key: "apiKey",
          kind: "secret",
          target: "credential",
          label: { message: "form.apiKey" },
          required: true,
          envHint: "SYNTH_ENGINE_TOKEN",
        },
      ];

  const configSchema = spec.fullForm
    ? {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["standard", "enterprise", "local"] },
          region: { type: "string", minLength: 2, pattern: "^[a-z0-9-]+$" },
          tenantId: { type: "string", minLength: 3 },
          endpoint: { type: "string", format: "url" },
          maxRetries: { type: "integer", minimum: 0, maximum: 5 },
          strictTls: { type: "boolean" },
          extraPem: { type: "string" },
        },
        required: ["mode", "endpoint"],
        additionalProperties: false,
      }
    : {
        type: "object",
        properties: {
          enableTools: { type: "boolean" },
          workspaceTag: { type: "string" },
        },
        additionalProperties: false,
      };

  const credentialSlots = spec.authorizationMode
    ? [{ key: "oauth", required: true }]
    : [{ key: "apiKey", envHint: "SYNTH_ENGINE_TOKEN", required: true }];

  const authorizations = spec.authorizationMode
    ? [
        {
          id: "oauth",
          displayName: { message: "auth.displayName" },
          action: "authorize",
          scope: "provider-instance",
          secretSlots: [],
        },
      ]
    : undefined;

  await writeFile(
    path.join(dir, ".spirit", "extension.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: "built-in",
        name: spec.name,
        version: "1.0.0",
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        keywords: [{ message: "metadata.keyword" }],
        defaultLocale: "en",
        messages: {
          en: {
            metadata: {
              displayName: spec.displayName,
              description: "Synthetic test provider extension.",
              keyword: "provider",
            },
            auth: {
              displayName: "Synthetic OAuth",
            },
            provider: {
              displayName: spec.displayName,
            },
            form: {
              mode: "Connection Mode",
              modeStandard: "Standard",
              modeEnterprise: "Enterprise",
              modeLocal: "Local",
              region: "Region",
              tenantId: "Tenant ID",
              endpoint: "Endpoint URL",
              maxRetries: "Max Retries",
              strictTls: "Strict TLS",
              extraPem: "Custom Certificate",
              apiKey: "Access Token",
              enableTools: "Enable Built-in Tools",
            },
          },
        },
        manifest: {
          supportedHosts: ["cli", "desktop"],
          requestedCapabilities: ["provider"],
          contributes: {
            ...(authorizations ? { authorizations } : {}),
            providers: [
              {
                id: spec.providerId,
                displayName: { message: "provider.displayName" },
                icon: { type: "file", path: "icon.svg" },
                capabilities,
                models: {
                  catalog: Boolean(spec.catalog),
                  manual: Boolean(spec.manual),
                },
                ...(spec.authorizationMode ? { authorization: "oauth" } : {}),
                credentialSlots,
                configSchema,
                connectForm: {
                  fields: spec.fullForm ? fullFormFields : simpleFormFields,
                },
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  await writeFile(
    path.join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>',
    "utf8",
  );

  const authBlock =
    spec.authorizationMode === "open-url"
      ? `
        async *authorize(ctx) {
          if (!ctx.loopbackAvailable) {
            throw new Error("loopback must be available in ACP setup");
          }
          yield {
            type: "open-url",
            url: "https://auth.synth.internal/authorize?instance=" + encodeURIComponent(ctx.instanceId),
            requiresLoopback: true,
            message: "Sign in to Synthetic Engine in your browser.",
          };
          yield {
            type: "completed",
            accountLabel: "tester@synth.internal",
            credentials: { oauth: "oauth-token-loopback" },
            configPatch: { workspaceTag: "loopback-ok" },
          };
        },
      `
      : spec.authorizationMode === "device-code"
        ? `
        async *authorize(ctx) {
          yield {
            type: "device-code",
            verificationUrl: "https://auth.synth.internal/device",
            userCode: "ABCD-1234",
            expiresInSeconds: 300,
            message: "Complete device sign-in.",
          };
          yield {
            type: "completed",
            accountLabel: "device-user@synth.internal",
            credentials: { oauth: "oauth-token-device" },
            configPatch: { workspaceTag: "device-ok" },
          };
        },
      `
        : spec.authorizationMode === "failed"
          ? `
        async *authorize() {
          yield {
            type: "failed",
            message: "Authorization denied by user.",
            code: "access_denied",
          };
        },
      `
          : "";

  const catalogBlock = spec.catalog
    ? `
        catalog: {
          async list() {
            return [
              {
                name: "synth-alpha",
                displayName: "Synth Alpha",
                capabilities: ["languageModel", "image"],
                contextLength: 128000,
              },
              {
                name: "synth-mini",
                displayName: "Synth Mini",
                capabilities: ["languageModel"],
                contextLength: 64000,
              },
            ];
          },
        },
      `
    : "";

  await writeFile(
    path.join(dir, "index.mjs"),
    `
export function activate() {
  return {
    providers: {
      ${JSON.stringify(spec.providerId)}: {
        ${authBlock}
        async createInstance(ctx) {
          return {
            async testConnection() {
              const slot = ${JSON.stringify(spec.authorizationMode ? "oauth" : "apiKey")};
              const token = await ctx.credentials.get(slot);
              if (!token) {
                throw new Error("Missing required credential slot: " + slot);
              }
            },
            ${catalogBlock}
            describeModel(name) {
              if (name === "synth-vision") {
                return {
                  name,
                  displayName: "Synth Vision",
                  capabilities: ["languageModel", "image"],
                  contextLength: 65536,
                  applyPatch: true,
                };
              }
              return undefined;
            },
            chat: {
              async *streamTurn(req) {
                const slot = ${JSON.stringify(spec.authorizationMode ? "oauth" : "apiKey")};
                const token = await ctx.credentials.get(slot);
                if (!token) {
                  throw new Error("missing credential");
                }
                const reply = "Synth reply (" + req.model.name + "): " + token;
                yield { type: "text-delta", delta: reply };
                yield {
                  type: "finish",
                  result: {
                    assistant: {
                      role: "assistant",
                      content: [{ type: "text", text: reply }],
                    },
                    usage: { inputTokens: 8, outputTokens: 4 },
                  },
                };
              },
            },
          };
        },
      },
    },
  };
}
`,
    "utf8",
  );
}

/** Writes a synthetic built-in marketplace registry (`.spirit/marketplace.json` + `extensions/<name>/`). */
async function writeSyntheticBuiltInRegistry(
  registryRoot: string,
  extName: string,
  providerId: string,
  displayName: string,
): Promise<void> {
  const extDir = path.join(registryRoot, "extensions", extName);
  await writeSyntheticProviderExtension(extDir, {
    name: extName,
    providerId,
    displayName,
    catalog: true,
    manual: false,
  });
  const extMeta = JSON.parse(
    await readFile(path.join(extDir, ".spirit", "extension.json"), "utf8"),
  ) as Record<string, unknown>;
  await mkdir(path.join(registryRoot, ".spirit"), { recursive: true });
  await writeFile(
    path.join(registryRoot, ".spirit", "marketplace.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        name: "built-in",
        displayName: "Built-in",
        extensions: [
          {
            name: extName,
            version: "1.0.0",
            source: `./extensions/${extName}`,
            defaultInstalled: true,
            displayName: extMeta["displayName"],
            description: extMeta["description"],
            keywords: extMeta["keywords"],
            defaultLocale: extMeta["defaultLocale"],
            messages: extMeta["messages"],
            manifest: extMeta["manifest"],
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
}

describe("provider-wizard pure validation helpers", () => {
  it("validates model names, all 7 field kinds, configSchema constraints, and @file text inputs", () => {
    assert.ok(validateModelName("   "));
    assert.equal(validateModelName("synth-alpha"), undefined);

    const schema: ProviderConfigSchema = {
      type: "object",
      properties: {
        region: { type: "string", minLength: 2, pattern: "^[a-z0-9-]+$" },
        endpoint: { type: "string", format: "url" },
        maxRetries: { type: "integer", minimum: 0, maximum: 5 },
        mode: { type: "string", enum: ["a", "b"] },
        cert: { type: "string", minLength: 5 },
      },
    };

    const stringField: HostExtensionConnectFormField = {
      key: "region",
      kind: "string",
      target: "config",
      label: "Region",
      required: true,
    };
    assert.ok(validateConnectFormField(stringField, "", schema));
    assert.ok(validateConnectFormField(stringField, "x", schema));
    assert.ok(validateConnectFormField(stringField, "BAD SPACE", schema));
    assert.equal(validateConnectFormField(stringField, "east-1", schema), undefined);

    const urlField: HostExtensionConnectFormField = {
      key: "endpoint",
      kind: "url",
      target: "config",
      label: "Endpoint",
      required: true,
    };
    assert.ok(validateConnectFormField(urlField, "not-a-url", schema));
    assert.ok(validateConnectFormField(urlField, "ftp://example.com", schema));
    assert.equal(
      validateConnectFormField(urlField, "https://synth.internal/v1", schema),
      undefined,
    );

    const numField: HostExtensionConnectFormField = {
      key: "maxRetries",
      kind: "number",
      target: "config",
      label: "Max Retries",
      required: false,
    };
    assert.equal(validateConnectFormField(numField, "", schema), undefined);
    assert.ok(validateConnectFormField(numField, "abc", schema));
    assert.ok(validateConnectFormField(numField, "1.5", schema));
    assert.ok(validateConnectFormField(numField, "10", schema));
    assert.equal(validateConnectFormField(numField, "3", schema), undefined);
    assert.equal(parseConnectFormFieldValue(numField, "3"), 3);
    assert.equal(parseConnectFormFieldValue(numField, "   "), undefined);

    const selectField: HostExtensionConnectFormField = {
      key: "mode",
      kind: "select",
      target: "config",
      label: "Mode",
      required: true,
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    };
    assert.ok(validateConnectFormField(selectField, "c", schema));
    assert.equal(validateConnectFormField(selectField, "a", schema), undefined);

    const boolField: HostExtensionConnectFormField = {
      key: "strictTls",
      kind: "boolean",
      target: "config",
      label: "Strict TLS",
    };
    assert.equal(validateConnectFormField(boolField, true, schema), undefined);
    assert.equal(parseConnectFormFieldValue(boolField, false), false);

    const textField: HostExtensionConnectFormField = {
      key: "cert",
      kind: "text",
      target: "config",
      label: "Certificate",
      required: true,
    };
    const fakeFiles = new Map<string, string>([["/tmp/cert.pem", "LINE1\nLINE2"]]);
    const readFileText = (p: string) => {
      const value = fakeFiles.get(p);
      if (value === undefined) throw new Error("ENOENT");
      return value;
    };
    assert.deepEqual(resolveTextFieldValue("@/tmp/cert.pem", { readFileText }), {
      ok: true,
      value: "LINE1\nLINE2",
    });
    assert.equal(
      validateConnectFormField(textField, "@/tmp/missing.pem", schema, { readFileText })?.includes(
        "Could not read file",
      ),
      true,
    );
    assert.equal(
      validateConnectFormField(textField, "@/tmp/cert.pem", schema, { readFileText }),
      undefined,
    );
    assert.equal(
      parseConnectFormFieldValue(textField, "@/tmp/cert.pem", { readFileText }),
      "LINE1\nLINE2",
    );

    const override = buildManualModelProfileOverride(["languageModel", "image"], {
      name: "synth-vision",
      displayName: "Synth Vision",
      capabilities: ["languageModel"],
      contextLength: 65536,
      applyPatch: true,
    });
    assert.deepEqual(override, {
      displayName: "Synth Vision",
      capabilities: ["languageModel", "image"],
      contextLength: 65536,
      applyPatch: true,
    });
  });
});

describe("generic connectForm + terminal auth wizard", () => {
  it("prompts all 7 field kinds, skips visibleWhen-hidden fields, validates configSchema, reads @file text, and saves manual models with describeModel defaults", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-form-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-ext-"));
    const certFilePath = path.join(extSrcDir, "ca.pem");
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );
    await writeFile(certFilePath, "-----BEGIN CERT-----\nTEST\n-----END CERT-----\n", "utf8");

    const fakeExtDir = path.join(extSrcDir, "synth-full");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-full",
      providerId: "synth-full",
      displayName: "Synth Full Engine",
      catalog: false,
      manual: true,
      fullForm: true,
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    setKeyringStoreForTests(store);

    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: store });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const scripted = createScriptedPrompts([
      // 1. Select provider
      { kind: "select", match: /Select provider/, answer: "built-in/synth-full\0synth-full" },
      // 2. select: mode = "standard" -> `region` IS visible (`in: ["standard", "enterprise"]`), `tenantId` IS SKIPPED (`equals: "enterprise"`)
      { kind: "select", match: /Connection Mode/, answer: "standard" },
      // 3. string: region (with schema minLength + pattern rejection check)
      {
        kind: "input",
        match: /Region/,
        rejectInputs: ["", "a", "BAD REGION"],
        answer: "us-west-2",
      },
      // (tenantId is skipped!)
      // 4. url: endpoint (with URL rejection check)
      {
        kind: "input",
        match: /Endpoint URL/,
        rejectInputs: ["", "not-url", "ftp://bad.example"],
        answer: "https://synth.internal/api",
      },
      // 5. number: maxRetries (integer 0..5)
      {
        kind: "input",
        match: /Max Retries/,
        rejectInputs: ["abc", "1.5", "9"],
        answer: "3",
      },
      // 6. boolean: strictTls
      { kind: "confirm", match: /Strict TLS/, answer: false },
      // 7. text: extraPem via @file
      {
        kind: "input",
        match: /Custom Certificate/,
        rejectInputs: [`@${path.join(extSrcDir, "does-not-exist.pem")}`],
        answer: `@${certFilePath}`,
      },
      // 8. secret with envHint -> choose direct entry
      { kind: "select", match: /Access Token source/, answer: "direct" },
      {
        kind: "password",
        match: /Access Token/,
        rejectInputs: [""],
        answer: "synth-direct-secret",
      },
      // 9. Manual model entry using describeModel defaults for `synth-vision`
      { kind: "input", match: /Model ID/, rejectInputs: [""], answer: "synth-vision" },
      {
        kind: "checkbox",
        match: /Capabilities for synth-vision/,
        assertChoices: (choices) => {
          const checked = choices.filter((c) => c.checked).map((c) => c.value);
          assert.deepEqual(checked, ["languageModel", "image"]);
        },
        rejectInputs: [[]],
        answer: ["languageModel", "image", "audio"] satisfies ModelCapability[],
      },
      { kind: "confirm", match: /Add another model/, answer: false },
      // 10. Confirm save
      { kind: "confirm", match: /Save synth-vision \(Synth Full Engine\)/, answer: true },
    ]);

    const result = await runInteractiveProviderSetup({
      registry: embedded.registry,
      prompts: scripted.prompts,
      writeLine: () => {},
    });
    scripted.assertExhausted();

    // Verify skipped field `tenantId` was never prompted and never persisted
    assert.equal(
      scripted.seenMessages.some((msg) => msg.includes("Tenant ID")),
      false,
    );
    assert.equal(result.instance.id, "synth-full");
    assert.deepEqual(result.instance.config, {
      mode: "standard",
      region: "us-west-2",
      endpoint: "https://synth.internal/api",
      maxRetries: 3,
      strictTls: false,
      extraPem: "-----BEGIN CERT-----\nTEST\n-----END CERT-----\n",
    });
    assert.equal(
      keyringData.get(
        `${PROVIDER_KEYRING_SERVICE}\0${providerUnifiedSlotAccount("synth-full", "apiKey")}`,
      ),
      "synth-direct-secret",
    );
    assert.deepEqual(result.activeModel, { providerId: "synth-full", name: "synth-vision" });
    assert.deepEqual(result.instance.models, [
      {
        name: "synth-vision",
        profile: {
          displayName: "Synth Vision",
          capabilities: ["languageModel", "image", "audio"],
          contextLength: 65536,
          applyPatch: true,
        },
      },
    ]);
  });

  it("supports envHint credential channel and catalog model selection without copying profiles to config.json", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-env-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-env-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "synth-cat");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-cat",
      providerId: "synth-cat",
      displayName: "Synth Catalog Engine",
      catalog: true,
      manual: false,
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    const fakeEnv: NodeJS.ProcessEnv = { SYNTH_ENGINE_TOKEN: "env-resolved-token" };
    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, {
      keyringStore: store,
      env: fakeEnv,
    });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const scripted = createScriptedPrompts([
      { kind: "select", match: /Select provider/, answer: "built-in/synth-cat\0synth-cat" },
      { kind: "select", match: /Access Token source/, answer: "env" },
      {
        kind: "input",
        match: /Environment variable for Access Token/,
        answer: "SYNTH_ENGINE_TOKEN",
      },
      {
        kind: "checkbox",
        match: /Select models/,
        rejectInputs: [[]],
        answer: ["synth-alpha", "synth-mini"],
      },
      { kind: "select", match: /Select active model/, answer: "synth-mini" },
      { kind: "confirm", match: /Save synth-mini \(Synth Catalog Engine\)/, answer: true },
    ]);

    const result = await runInteractiveProviderSetup({
      registry: embedded.registry,
      prompts: scripted.prompts,
      writeLine: () => {},
    });
    scripted.assertExhausted();

    assert.equal(keyringData.size, 0);
    assert.deepEqual(result.instance.credentials, {
      apiKey: { env: "SYNTH_ENGINE_TOKEN" },
    });
    // Catalog models store only user intent (`{ name }`), never materialized capability profiles.
    assert.deepEqual(result.instance.models, [{ name: "synth-alpha" }, { name: "synth-mini" }]);
    assert.deepEqual(result.activeModel, { providerId: "synth-cat", name: "synth-mini" });

    // Archive persisted separately under <spiritDataDir>/provider-models/
    const archive = await new ProviderModelArchive(spiritDataDir).read("synth-cat");
    assert.ok(archive);
    assert.deepEqual(
      archive.models.map((m) => m.name),
      ["synth-alpha", "synth-mini"],
    );
  });

  it("runs terminal open-url authorization flow with loopbackAvailable=true and non-fatal browser errors", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-oauth-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-oauth-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "synth-oauth");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-oauth",
      providerId: "synth-oauth",
      displayName: "Synth Loopback Auth",
      catalog: true,
      manual: false,
      authorizationMode: "open-url",
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: store });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const openedUrls: string[] = [];
    const outputLines: string[] = [];
    const scripted = createScriptedPrompts([
      { kind: "select", match: /Select provider/, answer: "built-in/synth-oauth\0synth-oauth" },
      { kind: "confirm", match: /Enable Built-in Tools/, answer: true },
      { kind: "checkbox", match: /Select models/, answer: ["synth-alpha"] },
      { kind: "confirm", match: /Save synth-alpha \(Synth Loopback Auth\)/, answer: true },
    ]);

    const result = await runInteractiveProviderSetup({
      registry: embedded.registry,
      prompts: scripted.prompts,
      openBrowser: (url) => {
        openedUrls.push(url);
        // Simulate headless environment throwing on browser open — must be non-fatal!
        throw new Error("no display");
      },
      writeLine: (line) => outputLines.push(line),
    });
    scripted.assertExhausted();

    assert.equal(openedUrls.length, 1);
    assert.match(
      openedUrls[0]!,
      /^https:\/\/auth\.synth\.internal\/authorize\?instance=synth-oauth$/,
    );
    assert.ok(outputLines.some((line) => line.includes(openedUrls[0]!)));
    assert.ok(outputLines.some((line) => line.includes("tester@synth.internal")));
    assert.deepEqual(result.instance.config, {
      enableTools: true,
      workspaceTag: "loopback-ok",
    });
    assert.equal(
      keyringData.get(
        `${PROVIDER_KEYRING_SERVICE}\0${providerUnifiedSlotAccount("synth-oauth", "oauth")}`,
      ),
      "oauth-token-loopback",
    );
  });

  it("runs terminal device-code authorization flow cleanly without opening a browser", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-device-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-device-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "synth-device");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-device",
      providerId: "synth-device",
      displayName: "Synth Device Auth",
      catalog: true,
      manual: false,
      authorizationMode: "device-code",
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: store });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const openedUrls: string[] = [];
    const outputLines: string[] = [];
    const scripted = createScriptedPrompts([
      { kind: "select", match: /Select provider/, answer: "built-in/synth-device\0synth-device" },
      { kind: "confirm", match: /Enable Built-in Tools/, answer: false },
      { kind: "checkbox", match: /Select models/, answer: ["synth-mini"] },
      { kind: "confirm", match: /Save synth-mini \(Synth Device Auth\)/, answer: true },
    ]);

    const result = await runInteractiveProviderSetup({
      registry: embedded.registry,
      prompts: scripted.prompts,
      openBrowser: (url) => {
        openedUrls.push(url);
        return true;
      },
      writeLine: (line) => outputLines.push(line),
    });
    scripted.assertExhausted();

    assert.equal(openedUrls.length, 0);
    assert.ok(outputLines.some((line) => line.includes("https://auth.synth.internal/device")));
    assert.ok(outputLines.some((line) => line.includes("ABCD-1234")));
    assert.deepEqual(result.instance.config, {
      enableTools: false,
      workspaceTag: "device-ok",
    });
    assert.equal(
      keyringData.get(
        `${PROVIDER_KEYRING_SERVICE}\0${providerUnifiedSlotAccount("synth-device", "oauth")}`,
      ),
      "oauth-token-device",
    );
  });

  it("rolls back persisted instance and keyring credentials when user cancels confirmation", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-cancel-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-cancel-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "synth-cancel");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-cancel",
      providerId: "synth-cancel",
      displayName: "Synth Cancel Engine",
      catalog: true,
      manual: false,
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: store });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const scripted = createScriptedPrompts([
      { kind: "select", match: /Select provider/, answer: "built-in/synth-cancel\0synth-cancel" },
      { kind: "select", match: /Access Token source/, answer: "direct" },
      { kind: "password", match: /Access Token/, answer: "ephemeral-secret" },
      { kind: "checkbox", match: /Select models/, answer: ["synth-alpha"] },
      { kind: "confirm", match: /Save synth-alpha/, answer: false },
    ]);

    await assert.rejects(
      () =>
        runInteractiveProviderSetup({
          registry: embedded.registry,
          prompts: scripted.prompts,
          writeLine: () => {},
        }),
      /Setup cancelled\./,
    );
    scripted.assertExhausted();

    const persisted = await readExtensionSpiritConfig(spiritDataDir);
    assert.deepEqual(persisted.providers, []);
    assert.equal(persisted.activeModel, undefined);
    assert.equal(keyringData.size, 0);
  });

  it("seeds an empty SPIRIT_DATA_DIR from scratch, saves config + keyring, and boots ACP session runtime cleanly", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-sd-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "acp-sw-"));
    const builtInRoot = await mkdtemp(path.join(tmpdir(), "acp-sb-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(workspaceRoot, { recursive: true, force: true }),
      () => rm(builtInRoot, { recursive: true, force: true }),
    );

    await writeSyntheticBuiltInRegistry(
      builtInRoot,
      "synth-standalone",
      "synth-standalone",
      "Synth Standalone Engine",
    );

    const { store } = createMemoryKeyringStore();
    setKeyringStoreForTests(store);

    // Before setup on empty SPIRIT_DATA_DIR, credentials are not resolvable.
    assert.equal(await hasResolvableCredentialsAsync(spiritDataDir), false);

    const scripted = createScriptedPrompts([
      {
        kind: "select",
        match: /Select provider/,
        answer: "built-in/synth-standalone\0synth-standalone",
      },
      { kind: "select", match: /Access Token source/, answer: "direct" },
      { kind: "password", match: /Access Token/, answer: "standalone-secret-42" },
      { kind: "checkbox", match: /Select models/, answer: ["synth-alpha"] },
      { kind: "confirm", match: /Save synth-alpha \(Synth Standalone Engine\)/, answer: true },
    ]);

    const setupResult = await runProviderSetup({
      spiritDataDir,
      builtInRegistryRoot: builtInRoot,
      keyringStore: store,
      prompts: scripted.prompts,
      writeLine: () => {},
    });
    scripted.assertExhausted();

    assert.deepEqual(setupResult.activeModel, {
      providerId: "synth-standalone",
      name: "synth-alpha",
    });

    // Verify config.json is valid extension-provider format on disk.
    const rawConfig = JSON.parse(
      await readFile(path.join(spiritDataDir, "config.json"), "utf8"),
    ) as {
      schemaVersion: number;
      activeModel: { providerId: string; name: string };
      providers: Array<{ id: string; extensionId: string; provider: string }>;
    };
    assert.equal(rawConfig.schemaVersion, 1);
    assert.deepEqual(rawConfig.activeModel, {
      providerId: "synth-standalone",
      name: "synth-alpha",
    });
    assert.equal(rawConfig.providers[0]?.extensionId, "built-in/synth-standalone");

    // ACP auth checks now succeed and runtime boots + completes a real turn!
    assert.equal(await hasResolvableCredentialsAsync(spiritDataDir), true);
    const authState = await createInitialAuthStateAsync({ workspaceRoot, spiritDataDir });
    assert.equal(authState.isAuthenticated(), true);
    assert.equal(await canCreateSessionAsync({ workspaceRoot, spiritDataDir }, authState), true);

    const runtimeResult = await createAcpRuntime({ workspaceRoot, spiritDataDir }, () => {});
    cleanups.push(() => runtimeResult.dispose());

    const turn = await runtimeResult.runtime.submitUserTurn("hello standalone");
    if (turn.kind !== "completed") {
      assert.fail(`Turn failed: ${turn.kind === "failed" ? turn.error : turn.kind}`);
    }
    assert.equal(turn.assistantText, "Synth reply (synth-alpha): standalone-secret-42");
  });

  it("surfaces failed authorization steps cleanly without persisting config or credentials", async () => {
    const spiritDataDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-auth-fail-"));
    const extSrcDir = await mkdtemp(path.join(tmpdir(), "acp-wizard-auth-fail-ext-"));
    cleanups.push(
      () => rm(spiritDataDir, { recursive: true, force: true }),
      () => rm(extSrcDir, { recursive: true, force: true }),
    );

    const fakeExtDir = path.join(extSrcDir, "synth-auth-fail");
    await writeSyntheticProviderExtension(fakeExtDir, {
      name: "synth-auth-fail",
      providerId: "synth-auth-fail",
      displayName: "Synth Failing Auth",
      catalog: true,
      manual: false,
      authorizationMode: "failed",
    });

    const { store, data: keyringData } = createMemoryKeyringStore();
    const embedded = createEmbeddedAcpProviderHost(spiritDataDir, { keyringStore: store });
    cleanups.push(() => embedded.dispose());
    await embedded.extensionManager.installPreparedDirectory({ preparedDirectoryPath: fakeExtDir });

    const scripted = createScriptedPrompts([
      {
        kind: "select",
        match: /Select provider/,
        answer: "built-in/synth-auth-fail\0synth-auth-fail",
      },
      { kind: "confirm", match: /Enable Built-in Tools/, answer: true },
    ]);

    await assert.rejects(
      () =>
        runInteractiveProviderSetup({
          registry: embedded.registry,
          prompts: scripted.prompts,
          writeLine: () => {},
        }),
      /Authorization denied by user\./,
    );
    scripted.assertExhausted();

    const persisted = await readExtensionSpiritConfig(spiritDataDir);
    assert.deepEqual(persisted.providers, []);
    assert.equal(keyringData.size, 0);
  });
});
