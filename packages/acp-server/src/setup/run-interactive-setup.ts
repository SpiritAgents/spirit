import { spawn } from "node:child_process";

import { checkbox, confirm, input, password, select } from "@inquirer/prompts";
import type {
  ExtensionSpiritConfigFile,
  ProviderCredentialChannel,
  ProviderInstanceConfigEntry,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import { deleteAllProviderInstanceCredentialsLocked } from "@spiritagent/config/provider-credentials";
import type { ModelRef } from "@spiritagent/config/schema";
import type { HostExtensionConnectFormField } from "@spiritagent/extensions";
import {
  isConnectFormFieldVisible,
  MODEL_CAPABILITIES,
  validateProviderConfigAgainstSchema,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import {
  allocateInstanceId,
  connectProviderInstance,
  disconnectProviderInstance,
  ProviderAuthorizationOrchestrator,
  readExtensionSpiritConfig,
  type ProviderContributionSummary,
  type ProviderHostRegistry,
  type ProviderModelArchiveRecord,
} from "@spiritagent/provider-host";

import {
  buildManualModelProfileOverride,
  formatFieldPromptMessage,
  parseConnectFormFieldValue,
  resolveFieldEnvHint,
  validateConnectFormField,
  validateModelName,
} from "./provider-wizard.js";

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
  confirm(options: { message: string; default?: boolean }): Promise<boolean>;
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
      password({
        message: options.message,
        ...(options.mask !== undefined ? { mask: options.mask } : {}),
        ...(options.validate !== undefined ? { validate: options.validate } : {}),
      }),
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
      confirm({
        message: options.message,
        ...(options.default !== undefined ? { default: options.default } : {}),
      }),
  };
}

/**
 * Best-effort cross-platform OS browser launch for `open-url` authorization steps.
 * Non-fatal on headless hosts; always prints the URL separately in the terminal.
 */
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
  contribution: ProviderContributionSummary;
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
      writeLine(`  ${field.description}`);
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
  contribution: ProviderContributionSummary;
  field: HostExtensionConnectFormField;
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

  if (field.kind === "select") {
    const choices = (field.options ?? []).map((option) => ({
      name: option.label,
      value: option.value,
      ...(option.description !== undefined ? { description: option.description } : {}),
    }));
    const defaultChoice = typeof field.default === "string" ? field.default : undefined;
    const selected = await prompts.select({
      message: field.label,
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
      message: field.label,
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

  // `string`, `url`, `number`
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
  accountLabel?: string;
  configPatch?: JsonObject;
  writtenCredentialSlots: string[];
}

export interface RunTerminalAuthorizationOptions {
  registry: ProviderHostRegistry;
  extensionId: string;
  providerId: string;
  instanceId: string;
  config: JsonObject;
  writeLine: (line: string) => void;
  openBrowser: (url: string) => Promise<boolean> | boolean;
  signal?: AbortSignal;
}

/**
 * Runs a headless `scope: "provider-instance"` authorization flow in the terminal with
 * `loopbackAvailable: true` (the `--setup` process runs on the same host as the user's browser).
 */
export async function runTerminalAuthorizationFlow(
  options: RunTerminalAuthorizationOptions,
): Promise<TerminalAuthorizationResult> {
  const orchestrator = new ProviderAuthorizationOrchestrator(options.registry);
  const { sessionId, step: firstStep } = await orchestrator.begin({
    extensionId: options.extensionId,
    providerId: options.providerId,
    instanceId: options.instanceId,
    config: options.config,
    loopbackAvailable: true,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });

  let completed = false;
  try {
    let step = firstStep;
    while (step !== undefined) {
      if (step.type === "open-url") {
        if (step.message) {
          options.writeLine(step.message);
        }
        options.writeLine(`Open this URL in your browser to authorize:\n  ${step.url}`);
        try {
          await options.openBrowser(step.url);
        } catch {
          // Best-effort browser launch; the URL has already been printed.
        }
        options.writeLine("Waiting for authorization to complete…");
        step = await orchestrator.nextStep(sessionId);
        continue;
      }

      if (step.type === "device-code") {
        if (step.message) {
          options.writeLine(step.message);
        }
        options.writeLine(`Visit: ${step.verificationUrl}`);
        options.writeLine(`Enter code: ${step.userCode}`);
        if (step.expiresInSeconds !== undefined) {
          options.writeLine(`Code expires in ${step.expiresInSeconds}s.`);
        }
        options.writeLine("Waiting for authorization to complete…");
        step = await orchestrator.nextStep(sessionId);
        continue;
      }

      if (step.type === "completed") {
        completed = true;
        if (step.accountLabel) {
          options.writeLine(`Authorized as ${step.accountLabel}.`);
        }
        return {
          ...(step.accountLabel !== undefined ? { accountLabel: step.accountLabel } : {}),
          ...(step.configPatch !== undefined ? { configPatch: step.configPatch } : {}),
          writtenCredentialSlots: Object.keys(step.credentials),
        };
      }

      if (step.type === "failed") {
        throw new Error(step.message || "Provider authorization failed.");
      }
    }

    const snapshot = orchestrator.poll(sessionId);
    if (snapshot?.status === "failed") {
      throw new Error(
        snapshot.lastStep?.type === "failed"
          ? snapshot.lastStep.message
          : "Provider authorization failed.",
      );
    }
    if (snapshot?.status === "cancelled") {
      throw new Error("Setup cancelled.");
    }
    completed = true;
    return {
      ...(snapshot?.configPatch !== undefined ? { configPatch: snapshot.configPatch } : {}),
      writtenCredentialSlots: [],
    };
  } finally {
    if (!completed) {
      await orchestrator.cancel(sessionId).catch(() => {});
    }
  }
}

async function promptManualModels(params: {
  prompts: SetupPromptAdapter;
  describeModel?: (name: string) => ModelProfile | undefined;
  existingNames: Set<string>;
}): Promise<ProviderModelIntentEntry[]> {
  const { prompts, describeModel, existingNames } = params;
  const added: ProviderModelIntentEntry[] = [];
  let addMore = true;

  while (addMore) {
    const rawName = await prompts.input({
      message: "Model ID",
      validate: (value) => validateModelName(value) ?? true,
    });
    const name = rawName.trim();
    const described = describeModel?.(name);
    const defaultCapabilities: readonly ModelCapability[] =
      described && described.capabilities.length > 0 ? described.capabilities : ["languageModel"];

    const capabilities = await prompts.checkbox<ModelCapability>({
      message: `Capabilities for ${name}`,
      choices: MODEL_CAPABILITIES.map((cap) => ({
        name: cap,
        value: cap,
        checked: defaultCapabilities.includes(cap),
      })),
      validate: (selected) => (selected.length > 0 ? true : "Select at least one capability."),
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

async function promptModelSelection(params: {
  contribution: ProviderContributionSummary;
  catalogModels: readonly ModelProfile[];
  prompts: SetupPromptAdapter;
  writeLine: (line: string) => void;
  describeModel?: (name: string) => ModelProfile | undefined;
}): Promise<{ models: ProviderModelIntentEntry[]; activeModelName: string }> {
  const { contribution, catalogModels, prompts, writeLine, describeModel } = params;
  const selectedModels: ProviderModelIntentEntry[] = [];
  const selectedNames = new Set<string>();
  const catalogByName = new Map(catalogModels.map((model) => [model.name, model]));

  if (contribution.models.catalog && catalogModels.length > 0) {
    const picked = await prompts.checkbox<string>({
      message: "Select models",
      choices: catalogModels.map((model) => ({
        name:
          model.displayName && model.displayName !== model.name
            ? `${model.name} — ${model.displayName}`
            : model.name,
        value: model.name,
      })),
      ...(contribution.models.manual
        ? {}
        : {
            validate: (choices) => (choices.length > 0 ? true : "Select at least one model."),
          }),
    });
    for (const modelName of picked) {
      if (!selectedNames.has(modelName)) {
        selectedNames.add(modelName);
        selectedModels.push({ name: modelName });
      }
    }
  } else if (contribution.models.catalog && catalogModels.length === 0) {
    writeLine(
      `[acp-server] Model catalog for ${contribution.displayName} returned no models; enter a model ID manually.`,
    );
  }

  const shouldPromptManual =
    selectedModels.length === 0 ||
    (contribution.models.manual &&
      (await prompts.confirm({
        message: "Add a manual model?",
        default: false,
      })));

  if (shouldPromptManual) {
    const manualModels = await promptManualModels({
      prompts,
      ...(describeModel !== undefined ? { describeModel } : {}),
      existingNames: selectedNames,
    });
    selectedModels.push(...manualModels);
  }

  if (selectedModels.length === 0) {
    throw new Error("At least one model must be selected.");
  }

  if (selectedModels.length === 1) {
    return { models: selectedModels, activeModelName: selectedModels[0]!.name };
  }

  const defaultActive =
    selectedModels.find((entry) => {
      const caps = entry.profile?.capabilities ?? catalogByName.get(entry.name)?.capabilities;
      return caps?.includes("languageModel");
    })?.name ?? selectedModels[0]!.name;

  const activeModelName = await prompts.select<string>({
    message: "Select active model",
    choices: selectedModels.map((entry) => {
      const catalogEntry = catalogByName.get(entry.name);
      const displayName = entry.profile?.displayName ?? catalogEntry?.displayName;
      return {
        name:
          displayName && displayName !== entry.name ? `${entry.name} — ${displayName}` : entry.name,
        value: entry.name,
      };
    }),
    default: defaultActive,
  });

  return { models: selectedModels, activeModelName };
}

export interface RunInteractiveProviderSetupOptions {
  registry: ProviderHostRegistry;
  prompts?: SetupPromptAdapter;
  openBrowser?: (url: string) => Promise<boolean> | boolean;
  readFileText?: (filePath: string) => string;
  writeLine?: (line: string) => void;
  locale?: string;
  signal?: AbortSignal;
}

export interface InteractiveProviderSetupResult {
  contribution: ProviderContributionSummary;
  instance: ProviderInstanceConfigEntry;
  config: ExtensionSpiritConfigFile;
  activeModel: ModelRef;
  archive?: ProviderModelArchiveRecord;
}

/**
 * Generic `connectForm` + headless authorization + model selection terminal wizard powered
 * entirely by `@spiritagent/provider-host` with zero vendor branches.
 */
export async function runInteractiveProviderSetup(
  options: RunInteractiveProviderSetupOptions,
): Promise<InteractiveProviderSetupResult> {
  const { registry, locale, signal } = options;
  const prompts = options.prompts ?? createInquirerPromptAdapter();
  const openBrowser = options.openBrowser ?? openExternalUrlInBrowser;
  const writeLine = options.writeLine ?? ((line: string) => console.error(line));

  const contributions = await registry.listContributions(locale);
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

  const existingConfig = await readExtensionSpiritConfig(registry.spiritDataDir);
  const instanceId = allocateInstanceId(
    existingConfig.providers.map((entry) => entry.id),
    contribution.providerId,
  );

  const collected = await promptConnectFormFields({
    contribution,
    prompts,
    writeLine,
    ...(options.readFileText !== undefined ? { readFileText: options.readFileText } : {}),
  });

  const mergedConfig: JsonObject = { ...collected.config };
  let authWrittenSlots: string[] = [];
  let instancePersisted = false;

  try {
    if (contribution.authorization !== undefined) {
      const authResult = await runTerminalAuthorizationFlow({
        registry,
        extensionId: contribution.extensionId,
        providerId: contribution.providerId,
        instanceId,
        config: mergedConfig,
        writeLine,
        openBrowser,
        ...(signal !== undefined ? { signal } : {}),
      });
      authWrittenSlots = authResult.writtenCredentialSlots;
      if (authResult.configPatch) {
        Object.assign(mergedConfig, authResult.configPatch);
      }
    }

    writeLine(`Connecting to ${contribution.displayName}…`);
    const initialConnect = await connectProviderInstance(registry, {
      extensionId: contribution.extensionId,
      providerId: contribution.providerId,
      instanceId,
      config: mergedConfig,
      ...(Object.keys(collected.credentials).length > 0
        ? { credentials: collected.credentials }
        : {}),
      ...(Object.keys(collected.credentialChannels).length > 0
        ? { credentialChannels: collected.credentialChannels }
        : {}),
      models: [],
      primeCatalog: contribution.models.catalog,
      ...(signal !== undefined ? { signal } : {}),
    });
    instancePersisted = true;

    let archive = initialConnect.archive;
    if (contribution.models.catalog && !archive) {
      archive = await registry.refreshCatalog(initialConnect.config, instanceId, {
        force: true,
        ...(signal !== undefined ? { signal } : {}),
      });
    }

    let describeModel: ((name: string) => ModelProfile | undefined) | undefined;
    if (contribution.models.manual || (archive?.models.length ?? 0) === 0) {
      try {
        const handle = await registry.getInstance(initialConnect.config, instanceId);
        describeModel = handle.instance.describeModel?.bind(handle.instance);
      } catch {
        describeModel = undefined;
      }
    }

    const { models, activeModelName } = await promptModelSelection({
      contribution,
      catalogModels: archive?.models ?? [],
      prompts,
      writeLine,
      ...(describeModel !== undefined ? { describeModel } : {}),
    });

    const confirmed = await prompts.confirm({
      message: `Save ${activeModelName} (${contribution.displayName}) as the active model?`,
      default: true,
    });
    if (!confirmed) {
      throw new Error("Setup cancelled.");
    }

    const activeModel: ModelRef = { providerId: instanceId, name: activeModelName };
    const finalConnect = await connectProviderInstance(registry, {
      extensionId: contribution.extensionId,
      providerId: contribution.providerId,
      instanceId,
      config: mergedConfig,
      ...(Object.keys(collected.credentialChannels).length > 0
        ? { credentialChannels: collected.credentialChannels }
        : {}),
      models,
      setActiveModel: activeModel,
      skipTestConnection: true,
      primeCatalog: false,
      ...(signal !== undefined ? { signal } : {}),
    });

    return {
      contribution,
      instance: finalConnect.instance,
      config: finalConnect.config,
      activeModel,
      ...(archive !== undefined ? { archive } : {}),
    };
  } catch (error) {
    if (instancePersisted) {
      await disconnectProviderInstance(registry, {
        instanceId,
        extraCredentialSlots: [...authWrittenSlots, ...Object.keys(collected.credentials)],
      }).catch(() => {});
    } else if (authWrittenSlots.length > 0) {
      const lockOptions =
        registry.keyringStoreOverride !== undefined ? { store: registry.keyringStoreOverride } : {};
      await deleteAllProviderInstanceCredentialsLocked(
        registry.spiritDataDir,
        instanceId,
        authWrittenSlots,
        lockOptions,
      ).catch(() => {});
    }
    throw error;
  }
}
