import { spawn } from "node:child_process";

import { checkbox, confirm, input, password, select } from "@inquirer/prompts";
import { modelsInDisplayOrder } from "@spiritagent/api/display-title";
import type {
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderInspectedModelDto,
  ProviderInstanceSummaryDto,
  ProviderListCatalogResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderModelsDescribeRequest,
  ProviderModelsDescribeResponse,
  ProviderModelsListResponse,
  ProviderModelsRefreshResponse,
} from "@spiritagent/api/types";
import { manualModelCapabilityChoices } from "@spiritagent/api/provider-readiness";
import type {
  ProviderCredentialChannel,
  ProviderManualModelEntry,
} from "@spiritagent/config/provider-config";
import type { ModelRef } from "@spiritagent/config/schema";
import {
  isConnectFormFieldVisible,
  supportsConversationModel,
  validateProviderConfigAgainstSchema,
  type ConnectFormField,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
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
  connectFormTextToString,
  formatFieldPromptMessage,
  parseConnectFormFieldValue,
  resolveFieldEnvHint,
  validateConnectFormField,
  validateModelName,
} from "./provider-wizard.js";

export interface ProviderSetupRpcCaller {
  call<Result = unknown>(method: string, params?: unknown): Promise<Result>;
}

export interface SetupSelectChoice<T extends string = string> {
  name: string;
  value: T;
  description?: string;
}

export interface SetupCheckboxChoice<T extends string = string> {
  name: string;
  value: T;
  checked?: boolean;
  description?: string;
}

/** Injectable terminal prompt adapter backed by `@inquirer/prompts` in production. */
export interface SetupPromptAdapter {
  input(options: {
    message: string;
    default?: string;
    validate?: (value: string) => boolean | string;
  }): Promise<string>;
  password(options: {
    message: string;
    signal?: AbortSignal;
    mask?: string;
    validate?: (value: string) => boolean | string;
  }): Promise<string>;
  select<T extends string>(options: {
    message: string;
    choices: ReadonlyArray<SetupSelectChoice<T>>;
    default?: T;
  }): Promise<T>;
  checkbox<T extends string>(options: {
    message: string;
    choices: ReadonlyArray<SetupCheckboxChoice<T>>;
    validate?: (choices: ReadonlyArray<{ value: T }>) => boolean | string;
  }): Promise<T[]>;
  confirm(options: { message: string; default?: boolean; signal?: AbortSignal }): Promise<boolean>;
}

export function createInquirerPromptAdapter(): SetupPromptAdapter {
  return {
    input: (options) =>
      input({
        message: options.message,
        ...(options.default !== undefined ? { default: options.default } : {}),
        ...(options.validate !== undefined ? { validate: options.validate } : {}),
      }),
    password: (options) =>
      password(
        {
          message: options.message,
          ...(options.mask !== undefined ? { mask: options.mask } : {}),
          ...(options.validate !== undefined ? { validate: options.validate } : {}),
        },
        options.signal ? { signal: options.signal } : undefined,
      ),
    select: <T extends string>(options: {
      message: string;
      choices: ReadonlyArray<SetupSelectChoice<T>>;
      default?: T;
    }) =>
      select<T>({
        message: options.message,
        choices: options.choices.map((choice) => ({
          name: choice.name,
          value: choice.value,
          ...(choice.description !== undefined ? { description: choice.description } : {}),
        })),
        ...(options.default !== undefined ? { default: options.default } : {}),
      }),
    checkbox: <T extends string>(options: {
      message: string;
      choices: ReadonlyArray<SetupCheckboxChoice<T>>;
      validate?: (choices: ReadonlyArray<{ value: T }>) => boolean | string;
    }) =>
      checkbox<T>({
        message: options.message,
        choices: options.choices.map((choice) => ({
          name: choice.name,
          value: choice.value,
          ...(choice.checked !== undefined ? { checked: choice.checked } : {}),
          ...(choice.description !== undefined ? { description: choice.description } : {}),
        })),
        ...(options.validate !== undefined ? { validate: options.validate } : {}),
      }),
    confirm: (options) =>
      confirm(
        {
          message: options.message,
          ...(options.default !== undefined ? { default: options.default } : {}),
        },
        options.signal ? { signal: options.signal } : undefined,
      ),
  };
}

export function openExternalUrlInBrowser(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const child =
      process.platform === "darwin"
        ? spawn("open", [url], { detached: true, stdio: "ignore" })
        : process.platform === "win32"
          ? spawn("cmd", ["/c", "start", "", url], {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
            })
          : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // Ignore launch errors in headless environments; the URL is printed to the terminal.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export interface CollectedConnectFormValues {
  config: JsonObject;
  credentials: Record<string, string>;
  credentialChannels: Record<string, ProviderCredentialChannel>;
}

export interface PromptConnectFormOptions {
  contribution: ProviderContributionSummaryDto;
  prompts: SetupPromptAdapter;
  writeLine: (line: string) => void;
  readFileText?: (filePath: string) => string;
}

/**
 * Prompts every visible field in `contribution.connectForm` sequentially, evaluating `visibleWhen`
 * against values collected so far and validating each input against `configSchema`.
 */
export async function promptConnectFormFields(
  options: PromptConnectFormOptions,
): Promise<CollectedConnectFormValues> {
  const { contribution, prompts, writeLine, readFileText } = options;
  const config: JsonObject = {};
  const credentials: Record<string, string> = {};
  const credentialChannels: Record<string, ProviderCredentialChannel> = {};
  const formValues: Record<string, unknown> = {};
  const textOptions = readFileText !== undefined ? { readFileText } : {};

  for (const field of contribution.connectForm.fields) {
    if (!isConnectFormFieldVisible(field, formValues)) {
      continue;
    }
    if (field.description) {
      writeLine(`  ${connectFormTextToString(field.description)}`);
    }
    if (field.helpUrl) {
      writeLine(`  Help: ${field.helpUrl}`);
    }

    await promptSingleConnectFormField({
      contribution,
      field,
      prompts,
      textOptions,
      config,
      credentials,
      credentialChannels,
      formValues,
    });
  }

  const schemaErrors = validateProviderConfigAgainstSchema(contribution.configSchema, config);
  if (schemaErrors.length > 0) {
    throw new Error(`Invalid provider configuration: ${schemaErrors.join(" ")}`);
  }

  return { config, credentials, credentialChannels };
}

async function promptSingleConnectFormField(params: {
  contribution: ProviderContributionSummaryDto;
  field: ConnectFormField;
  prompts: SetupPromptAdapter;
  textOptions: { readFileText?: (filePath: string) => string };
  config: JsonObject;
  credentials: Record<string, string>;
  credentialChannels: Record<string, ProviderCredentialChannel>;
  formValues: Record<string, unknown>;
}): Promise<void> {
  const {
    contribution,
    field,
    prompts,
    textOptions,
    config,
    credentials,
    credentialChannels,
    formValues,
  } = params;

  const label = connectFormTextToString(field.label);

  if (field.kind === "select") {
    const choices = (field.options ?? []).map((option) => ({
      name: connectFormTextToString(option.label),
      value: option.value,
      ...(option.description !== undefined
        ? { description: connectFormTextToString(option.description) }
        : {}),
    }));
    const defaultChoice = typeof field.default === "string" ? field.default : undefined;
    const selected = await prompts.select({
      message: label,
      choices,
      ...(defaultChoice !== undefined ? { default: defaultChoice } : {}),
    });
    const error = validateConnectFormField(field, selected, contribution.configSchema);
    if (error) {
      throw new Error(error);
    }
    formValues[field.key] = selected;
    if (field.target === "config") {
      config[field.key] = selected;
    } else {
      credentials[field.key] = selected;
    }
    return;
  }

  if (field.kind === "boolean") {
    const answer = await prompts.confirm({
      message: label,
      default: typeof field.default === "boolean" ? field.default : false,
    });
    formValues[field.key] = answer;
    if (field.target === "config") {
      config[field.key] = answer;
    } else {
      credentials[field.key] = String(answer);
    }
    return;
  }

  if (field.kind === "secret") {
    const envHint =
      field.target === "credential" ? resolveFieldEnvHint(contribution, field) : undefined;
    if (envHint) {
      const modeChoices: Array<SetupSelectChoice<"direct" | "env" | "skip">> = [
        { name: "Enter secret directly (saved to keyring)", value: "direct" },
        { name: `Use environment variable (${envHint})`, value: "env" },
      ];
      if (!field.required) {
        modeChoices.push({ name: "Skip (leave unset)", value: "skip" });
      }
      const mode = await prompts.select({
        message: `${field.label} source`,
        choices: modeChoices,
        default: "direct",
      });
      if (mode === "skip") {
        return;
      }
      if (mode === "env") {
        const envName = await prompts.input({
          message: `Environment variable for ${field.label}`,
          default: envHint,
          validate: (value) => (value.trim() ? true : "Environment variable name is required."),
        });
        const trimmedEnv = envName.trim();
        credentialChannels[field.key] = { env: trimmedEnv };
        formValues[field.key] = `env:${trimmedEnv}`;
        return;
      }
    }

    const rawSecret = await prompts.password({
      message: formatFieldPromptMessage(field),
      mask: "*",
      validate: (value) =>
        validateConnectFormField(field, value, contribution.configSchema) ?? true,
    });
    const parsed = parseConnectFormFieldValue(field, rawSecret);
    if (parsed !== undefined) {
      formValues[field.key] = parsed;
      if (field.target === "config") {
        config[field.key] = parsed;
      } else {
        credentials[field.key] = String(parsed);
      }
    }
    return;
  }

  if (field.kind === "text") {
    const envHint =
      field.target === "credential" ? resolveFieldEnvHint(contribution, field) : undefined;
    if (envHint) {
      const modeChoices: Array<SetupSelectChoice<"direct" | "env" | "skip">> = [
        { name: "Enter text or @path/to/file (saved to keyring)", value: "direct" },
        { name: `Use environment variable (${envHint})`, value: "env" },
      ];
      if (!field.required) {
        modeChoices.push({ name: "Skip (leave unset)", value: "skip" });
      }
      const mode = await prompts.select({
        message: `${field.label} source`,
        choices: modeChoices,
        default: "direct",
      });
      if (mode === "skip") {
        return;
      }
      if (mode === "env") {
        const envName = await prompts.input({
          message: `Environment variable for ${field.label}`,
          default: envHint,
          validate: (value) => (value.trim() ? true : "Environment variable name is required."),
        });
        const trimmedEnv = envName.trim();
        credentialChannels[field.key] = { env: trimmedEnv };
        formValues[field.key] = `env:${trimmedEnv}`;
        return;
      }
    }

    const defaultValue = typeof field.default === "string" ? field.default : undefined;
    const rawText = await prompts.input({
      message: formatFieldPromptMessage(field),
      ...(defaultValue !== undefined ? { default: defaultValue } : {}),
      validate: (value) =>
        validateConnectFormField(field, value, contribution.configSchema, textOptions) ?? true,
    });
    const parsed = parseConnectFormFieldValue(field, rawText, textOptions);
    if (parsed !== undefined) {
      formValues[field.key] = parsed;
      if (field.target === "config") {
        config[field.key] = parsed;
      } else {
        credentials[field.key] = String(parsed);
      }
    }
    return;
  }

  const defaultValue = field.default !== undefined ? String(field.default) : undefined;
  const rawInput = await prompts.input({
    message: formatFieldPromptMessage(field),
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    validate: (value) => validateConnectFormField(field, value, contribution.configSchema) ?? true,
  });
  const parsed = parseConnectFormFieldValue(field, rawInput);
  if (parsed !== undefined) {
    formValues[field.key] = parsed;
    if (field.target === "config") {
      config[field.key] = parsed;
    } else {
      credentials[field.key] = String(parsed);
    }
  }
}

export interface TerminalAuthorizationResult {
  instanceId: string;
  accountLabel?: string;
  configPatch?: JsonObject;
  writtenCredentialSlots: string[];
}

export interface RunTerminalAuthorizationOptions {
  prompts?: Pick<SetupPromptAdapter, "password" | "confirm">;
  rpc: ProviderSetupRpcCaller;
  extensionId: string;
  providerId: string;
  instanceId?: string;
  config: JsonObject;
  writeLine: (line: string) => void;
  openBrowser: (url: string) => Promise<boolean> | boolean;
  signal?: AbortSignal;
}

export async function runTerminalAuthorizationFlow(
  options: RunTerminalAuthorizationOptions,
): Promise<TerminalAuthorizationResult> {
  const beginRequest: ProviderAuthBeginRequest = {
    extensionId: options.extensionId,
    providerId: options.providerId,
    ...(options.instanceId !== undefined ? { instanceId: options.instanceId } : {}),
    config: options.config,
    loopbackAvailable: true,
  };
  const begun = await options.rpc.call<ProviderAuthBeginResponse>(
    PROVIDER_AUTH_BEGIN,
    beginRequest,
  );
  const { sessionId, instanceId } = begun;

  const abortListener = () => {
    void options.rpc
      .call(PROVIDER_AUTH_CANCEL, { sessionId } satisfies ProviderAuthCancelRequest)
      .catch(() => {});
  };
  options.signal?.addEventListener("abort", abortListener, { once: true });

  let completed = false;
  try {
    let step = begun.step;
    let status = begun.status;
    let configPatch = begun.configPatch;

    while (step !== undefined) {
      let authorizationCode: string | undefined;
      let confirmInstall: string | undefined;
      if (step.type === "install-required") {
        if (step.error) options.writeLine(step.error);
        const prompts = options.prompts ?? createInquirerPromptAdapter();
        const accepted = await prompts.confirm({
          message: `Install ${step.name} (${step.command}) for your user account to continue?`,
          default: false,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (!accepted) throw new Error("Setup cancelled.");
        confirmInstall = step.requestId;
      } else if (step.type === "installing") {
        options.writeLine(`Installing ${step.name}…`);
      } else if (step.type === "open-url" || step.type === "authorization-code") {
        if (step.message) options.writeLine(step.message);
        options.writeLine(`Open this URL in your browser to authorize:\n  ${step.url}`);
        try {
          await options.openBrowser(step.url);
        } catch {
          // Best-effort browser launch; the URL has already been printed.
        }
        if (step.type === "authorization-code") {
          const prompts = options.prompts ?? createInquirerPromptAdapter();
          authorizationCode = await prompts.password({
            message: "Authorization Code",
            mask: "*",
            validate: (code) => Boolean(code.trim()),
            ...(options.signal ? { signal: options.signal } : {}),
          });
        }
      } else if (step.type === "waiting") {
        if (step.message) options.writeLine(step.message);
      } else if (step.type === "device-code") {
        if (step.message) options.writeLine(step.message);
        options.writeLine(`Visit: ${step.verificationUrl}`);
        options.writeLine(`Enter code: ${step.userCode}`);
        if (step.expiresInSeconds !== undefined) {
          options.writeLine(`Code expires in ${step.expiresInSeconds}s.`);
        }
      } else if (step.type === "completed") {
        completed = true;
        if (step.accountLabel) {
          options.writeLine(`Authorized as ${step.accountLabel}.`);
        }
        return {
          instanceId,
          ...(step.accountLabel !== undefined ? { accountLabel: step.accountLabel } : {}),
          ...(step.configPatch !== undefined
            ? { configPatch: step.configPatch }
            : configPatch !== undefined
              ? { configPatch }
              : {}),
          writtenCredentialSlots: step.credentialSlots,
        };
      }

      if (step.type === "failed") {
        throw new Error(step.message || "Provider authorization failed.");
      }
      options.signal?.throwIfAborted();
      if (step.type !== "installing" && !confirmInstall)
        options.writeLine("Waiting for authorization to complete…");
      const next = await options.rpc.call<ProviderAuthPollResponse>(PROVIDER_AUTH_POLL, {
        sessionId,
        advance: true,
        ...(authorizationCode !== undefined ? { authorizationCode } : {}),
        ...(confirmInstall !== undefined ? { confirmInstall } : {}),
      } satisfies ProviderAuthPollRequest);
      step = next.step;
      status = next.status;
      configPatch = next.configPatch ?? configPatch;
    }

    if (status === "failed") {
      throw new Error("Provider authorization failed.");
    }
    if (status === "cancelled") {
      throw new Error("Setup cancelled.");
    }
    completed = true;
    return {
      instanceId,
      ...(configPatch !== undefined ? { configPatch } : {}),
      writtenCredentialSlots: [],
    };
  } finally {
    options.signal?.removeEventListener("abort", abortListener);
    if (!completed) {
      await options.rpc
        .call(PROVIDER_AUTH_CANCEL, { sessionId } satisfies ProviderAuthCancelRequest)
        .catch(() => {});
    }
  }
}

async function promptManualModels(params: {
  prompts: SetupPromptAdapter;
  contribution: ProviderContributionSummaryDto;
  describeModel?: (name: string) => Promise<ModelProfile | undefined>;
  existingNames: Set<string>;
}): Promise<ProviderManualModelEntry[]> {
  const { prompts, describeModel, existingNames } = params;
  const choices = manualModelCapabilityChoices(params.contribution);
  const added: ProviderManualModelEntry[] = [];
  let addMore = true;

  while (addMore) {
    const rawName = await prompts.input({
      message: "Model ID",
      validate: (value) => validateModelName(value) ?? true,
    });
    const name = rawName.trim();
    const described = describeModel ? await describeModel(name).catch(() => undefined) : undefined;
    const defaults =
      described?.capabilities ??
      (params.contribution.capabilities.includes("chat") ||
      params.contribution.capabilities.includes("harness")
        ? ["languageModel"]
        : [params.contribution.modelCapabilities?.[0]?.id]);

    const capabilities = await prompts.checkbox<ModelCapability>({
      message: `Capabilities for ${name}`,
      choices: choices.map((choice) => ({
        name: "displayName" in choice ? `${choice.displayName} (${choice.id})` : choice.id,
        value: choice.id,
        checked: defaults.includes(choice.id),
      })),
      validate: (selected) =>
        supportsConversationModel(
          { profile: { capabilities: selected.map((choice) => choice.value) } },
          params.contribution,
        ) || "Select a language model or a generation capability.",
    });

    const profile = buildManualModelProfileOverride(capabilities, described);
    if (!existingNames.has(name)) {
      existingNames.add(name);
      added.push({ name, profile });
    } else {
      const existingIndex = added.findIndex((entry) => entry.name === name);
      if (existingIndex >= 0) {
        added[existingIndex] = { name, profile };
      }
    }

    addMore = await prompts.confirm({
      message: "Add another model?",
      default: false,
    });
  }

  return added;
}

interface SelectableModelOption {
  name: string;
  displayName?: string;
  capabilities?: readonly ModelCapability[];
}

async function selectActiveModelName(
  options: readonly SelectableModelOption[],
  prompts: SetupPromptAdapter,
): Promise<string> {
  if (options.length === 0) {
    throw new Error("At least one model must be selected.");
  }

  if (options.length === 1) {
    return options[0]!.name;
  }

  const defaultActive =
    options.find((entry) => entry.capabilities?.includes("languageModel"))?.name ??
    options[0]!.name;

  const displayTitle = (entry: SelectableModelOption) => entry.displayName?.trim() || entry.name;
  return prompts.select<string>({
    message: "Select active model",
    choices: modelsInDisplayOrder(options, displayTitle).map((entry) => {
      const title = displayTitle(entry);
      return {
        name: title === entry.name ? title : `${title} — ${entry.name}`,
        value: entry.name,
      };
    }),
    default: defaultActive,
  });
}

export interface RunInteractiveProviderSetupOptions {
  rpc: ProviderSetupRpcCaller;
  prompts?: SetupPromptAdapter;
  openBrowser?: (url: string) => Promise<boolean> | boolean;
  readFileText?: (filePath: string) => string;
  writeLine?: (line: string) => void;
  locale?: string;
  signal?: AbortSignal;
}

export interface InteractiveProviderSetupResult {
  contribution: ProviderContributionSummaryDto;
  instance: ProviderInstanceSummaryDto;
  activeModel?: ModelRef;
  models?: ProviderInspectedModelDto[];
}

export async function runInteractiveProviderSetup(
  options: RunInteractiveProviderSetupOptions,
): Promise<InteractiveProviderSetupResult> {
  const { rpc, locale, signal } = options;
  const prompts = options.prompts ?? createInquirerPromptAdapter();
  const openBrowser = options.openBrowser ?? openExternalUrlInBrowser;
  const writeLine = options.writeLine ?? ((line: string) => console.error(line));

  const catalog = await rpc.call<ProviderListCatalogResponse>(
    PROVIDER_LIST_CATALOG,
    locale !== undefined ? { locale } : {},
  );
  const contributions = catalog.items;
  if (contributions.length === 0) {
    throw new Error(
      "No provider extensions are installed. Install a provider extension or reinstall @spiritagent/acp-server.",
    );
  }

  const selectedKey = await prompts.select({
    message: "Select provider",
    choices: contributions.map((item) => ({
      name: item.displayName,
      value: `${item.extensionId}\0${item.providerId}`,
    })),
  });
  const contribution = contributions.find(
    (item) => `${item.extensionId}\0${item.providerId}` === selectedKey,
  );
  if (!contribution) {
    throw new Error("Selected provider contribution is no longer available.");
  }

  const collected = await promptConnectFormFields({
    contribution,
    prompts,
    writeLine,
    ...(options.readFileText !== undefined ? { readFileText: options.readFileText } : {}),
  });

  const mergedConfig: JsonObject = { ...collected.config };
  let instanceId: string | undefined;
  let authWrittenSlots: string[] = [];
  let instancePersisted = false;

  try {
    if (contribution.authorization !== undefined) {
      const authResult = await runTerminalAuthorizationFlow({
        rpc,
        prompts,
        extensionId: contribution.extensionId,
        providerId: contribution.providerId,
        config: mergedConfig,
        writeLine,
        openBrowser,
        ...(signal !== undefined ? { signal } : {}),
      });
      instanceId = authResult.instanceId;
      authWrittenSlots = authResult.writtenCredentialSlots;
      if (authResult.configPatch) {
        Object.assign(mergedConfig, authResult.configPatch);
      }
    }

    writeLine(`Connecting to ${contribution.displayName}…`);
    const initialConnectRequest: ProviderConnectRequest = {
      extensionId: contribution.extensionId,
      providerId: contribution.providerId,
      ...(instanceId !== undefined ? { instanceId } : {}),
      config: mergedConfig,
      ...(Object.keys(collected.credentials).length > 0
        ? { credentials: collected.credentials }
        : {}),
      ...(Object.keys(collected.credentialChannels).length > 0
        ? { credentialChannels: collected.credentialChannels }
        : {}),
      primeCatalog: contribution.models.catalog,
      ...(contribution.models.catalog ? { setActiveModel: true } : {}),
    };
    const initialConnect = await rpc.call<ProviderConnectResponse>(
      PROVIDER_CONNECT,
      initialConnectRequest,
    );
    instanceId = initialConnect.instance.id;
    instancePersisted = true;

    if (contribution.models.catalog) {
      const listed = await rpc.call<ProviderModelsListResponse>(PROVIDER_MODELS_LIST, {
        instanceId,
      });
      let discoveredModels: ProviderInspectedModelDto[] = listed.models;
      if (discoveredModels.length === 0) {
        const refreshed = await rpc
          .call<ProviderModelsRefreshResponse>(PROVIDER_MODELS_REFRESH, {
            instanceId,
            force: true,
          })
          .catch(() => undefined);
        discoveredModels = refreshed?.models ?? [];
      }

      const selectableModels = discoveredModels.filter((model) =>
        supportsConversationModel(model, contribution),
      );
      if (selectableModels.length > 0) {
        writeLine(
          `Discovered ${discoveredModels.length} ${discoveredModels.length === 1 ? "model" : "models"} from ${contribution.displayName}.`,
        );
        const activeModelName = await selectActiveModelName(
          selectableModels.map((model) => ({
            name: model.name,
            ...(model.profile?.displayName !== undefined
              ? { displayName: model.profile.displayName }
              : {}),
            ...(model.profile?.capabilities !== undefined
              ? { capabilities: model.profile.capabilities }
              : {}),
          })),
          prompts,
        );
        const activeModel: ModelRef = { providerId: instanceId, name: activeModelName };
        const alreadyActive =
          initialConnect.activeModel?.providerId === activeModel.providerId &&
          initialConnect.activeModel?.name === activeModel.name;

        if (alreadyActive) {
          return {
            contribution,
            instance: initialConnect.instance,
            activeModel,
            models: discoveredModels,
          };
        }

        const finalConnectRequest: ProviderConnectRequest = {
          extensionId: contribution.extensionId,
          providerId: contribution.providerId,
          instanceId,
          config: mergedConfig,
          ...(Object.keys(collected.credentialChannels).length > 0
            ? { credentialChannels: collected.credentialChannels }
            : {}),
          setActiveModel: activeModel,
          skipTestConnection: true,
          primeCatalog: false,
        };
        const finalConnect = await rpc.call<ProviderConnectResponse>(
          PROVIDER_CONNECT,
          finalConnectRequest,
        );
        return {
          contribution,
          instance: finalConnect.instance,
          activeModel,
          models: discoveredModels,
        };
      }

      if (!contribution.models.manual) {
        writeLine(
          `No available conversation models for ${contribution.displayName}. Refresh the catalog later.`,
        );
        return {
          contribution,
          instance: initialConnect.instance,
          models: discoveredModels,
        };
      }

      writeLine(
        `No available conversation models for ${contribution.displayName}. Enter a model ID manually.`,
      );
    }

    if (!contribution.models.manual) {
      return {
        contribution,
        instance: initialConnect.instance,
      };
    }

    const describeModel = async (modelName: string): Promise<ModelProfile | undefined> => {
      const response = await rpc.call<ProviderModelsDescribeResponse>(PROVIDER_MODELS_DESCRIBE, {
        instanceId: instanceId!,
        modelName,
      } satisfies ProviderModelsDescribeRequest);
      return response.profile;
    };

    const manualModels = await promptManualModels({
      prompts,
      contribution,
      describeModel,
      existingNames: new Set<string>(),
    });
    if (manualModels.length === 0) {
      throw new Error("At least one model must be selected.");
    }

    const activeModelName = await selectActiveModelName(
      manualModels.map((entry) => ({
        name: entry.name,
        ...(entry.profile?.displayName !== undefined
          ? { displayName: entry.profile.displayName }
          : {}),
        ...(entry.profile?.capabilities !== undefined
          ? { capabilities: entry.profile.capabilities }
          : {}),
      })),
      prompts,
    );
    const activeModel: ModelRef = { providerId: instanceId, name: activeModelName };
    const added = await rpc.call<ProviderManualModelsAddResponse>(PROVIDER_MANUAL_MODELS_ADD, {
      instanceId,
      models: manualModels,
      setActiveModel: activeModel,
    } satisfies ProviderManualModelsAddRequest);

    return {
      contribution,
      instance: added.instance,
      activeModel,
    };
  } catch (error) {
    if (instancePersisted && instanceId !== undefined) {
      await rpc
        .call(PROVIDER_DISCONNECT, {
          instanceId,
          ...(authWrittenSlots.length > 0 ? { extraCredentialSlots: authWrittenSlots } : {}),
        } satisfies ProviderDisconnectRequest)
        .catch(() => {});
    }
    throw error;
  }
}
