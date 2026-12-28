import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { parseHooksConfigFile, parseMcpConfigFile } from "@spiritagent/agent-core";
import {
  assertDeclaredInstructionContributionFiles as assertToolkitDeclaredInstructionContributionFiles,
  assertNoSelfConsumption,
  EXTENSION_DUMP_FILE_NAME,
  isContributionPointId,
  MARKETPLACE_EXTENSION_NAME_PATTERN,
  normalizeManifestConsumes,
  parseContributionPointDefinitions,
  parseExtensionDumpText,
  parseHookContributionPresentations,
  parseLocalizableText,
  parseManifestExports,
  parseMcpContributionPresentations,
  parseRuleContributionPresentation,
  parseSkillContributionPresentations,
  parseSupportedHosts,
  type MarketplaceExtensionDump,
} from "@spiritagent/extension-toolkit";
import { isSpiritIconName } from "@spiritagent/icons/names";
import { SPIRIT_DIR_NAME } from "@spiritagent/instructions/storage";
import {
  CONNECT_FORM_FIELD_KINDS,
  EFFORT_TOKENS,
  isModelCapability,
  isCoreModelCapability,
  type ModelCapabilityDefinition,
  type ProviderModelCapabilityBinding,
  PROVIDER_MANIFEST_CAPABILITIES,
  type ConnectFormVisibleWhen,
  type JsonPrimitive,
  type JsonValue,
  type LocalizedToolCardHeadlines,
  type ProviderBuiltinToolDeclaration,
  type ProviderConfigSchema,
  type ProviderConfigSchemaProperty,
  type ProviderCredentialSlotDeclaration,
  type ProviderManifestCapability,
  type ToolCardHeadlineCopy,
} from "@spiritagent/provider";

import { localizeExtensionText } from "../localization.js";
import {
  composeExtensionId,
  SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS,
  SUPPORTED_HOST_EXTENSION_AUTHORIZATION_SCOPES,
  SUPPORTED_HOST_EXTENSION_CLI_UI_SLOTS,
  SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES,
  SUPPORTED_HOST_EXTENSION_CLI_UI_VARIANTS,
  SUPPORTED_HOST_EXTENSION_DESKTOP_TAB_SCOPES,
  SUPPORTED_HOST_EXTENSION_DESKTOP_VIEW_CHROMES,
  SUPPORTED_HOST_EXTENSION_REQUESTED_CAPABILITIES,
  SUPPORTED_HOST_EXTENSION_SEARCH_TABS,
  SUPPORTED_HOST_EXTENSION_SETTING_TYPES,
  type HostExtensionActivationEventName,
  type HostExtensionAuthorizationDefinition,
  type HostExtensionCliContributionSet,
  type HostExtensionCliUiHookDefinition,
  type HostExtensionCliUiHookTokens,
  type HostExtensionConnectForm,
  type HostExtensionConnectFormField,
  type HostExtensionConnectFormSelectOption,
  type HostExtensionContributionPointDefinition,
  type HostExtensionContributionSet,
  type HostExtensionCustomContributionValue,
  type HostExtensionDesktopContributionSet,
  type HostExtensionDesktopCssDefinition,
  type HostExtensionDesktopLinkHandlerDefinition,
  type HostExtensionDesktopSettingsPageDefinition,
  type HostExtensionDesktopPageDefinition,
  type HostExtensionDesktopTabIcon,
  type HostExtensionDesktopViewDefinition,
  type HostExtensionJsonSchema,
  type HostExtensionManifest,
  type HostExtensionProviderContribution,
  type HostExtensionRequestedCapability,
  type HostExtensionSearchDefinition,
  type HostExtensionSearchItemDefinition,
  type HostExtensionSettingDefaultValue,
  type HostExtensionSettingDefinition,
  type HostExtensionSettingOption,
  type HostExtensionSettingType,
} from "./types.js";

const EXTENSION_FIELD_KEY_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u;
const EXTENSION_SECRET_SLOT_KEY_PATTERN = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/u;
const LINK_HANDLER_SCHEME_WILDCARDS = new Set(["http://*", "https://*"]);

interface HostExtensionManifestParseOptions {
  locale?: string;
  readRelativeTextFile?: (relativePath: string, fieldName: string) => Promise<string>;
  listRelativeChildDirectories?: (relativePath: string) => Promise<string[]>;
}

type ExtensionLocalizedField = (value: unknown, fieldName: string) => string;
type ExtensionAllLocalesField = (value: unknown, fieldName: string) => Record<string, string>;

export function normalizeArchivePath(filePath: string): string {
  return filePath.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

export function assertSafeRelativePath(filePath: string, label: string): void {
  const normalized = normalizeArchivePath(filePath);
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/u.test(normalized)) {
    throw new Error(`Extension ${label} must be a relative path.`);
  }

  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`Extension ${label} contains an illegal path segment.`);
  }
}

export async function readPreparedExtensionManifestDirectory(
  preparedDirectoryPath: string,
): Promise<HostExtensionManifest> {
  const dumpPath = path.join(preparedDirectoryPath, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME);
  if (!existsSync(dumpPath)) {
    throw new Error(
      `The prepared extension directory is missing ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`,
    );
  }
  return readInstalledExtensionDump(dumpPath, preparedDirectoryPath);
}

export async function readInstalledExtensionDump(
  dumpPath: string,
  directoryPath: string,
  locale?: string,
): Promise<HostExtensionManifest> {
  const raw = await readFile(dumpPath, "utf8");
  const dump = parseExtensionDumpText(raw);
  return buildHostExtensionManifestFromDump(dump, directoryPath, { locale });
}

export async function readInstalledExtensionSecretState(
  dumpPath: string,
): Promise<{ id: string; secretSlots: string[] }> {
  const parsed: unknown = JSON.parse(await readFile(dumpPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`The installed extension dump must be an object: ${dumpPath}`);
  }
  const sourceId = stringField(parsed.sourceId, "extension.json.sourceId");
  const name = stringField(parsed.name, "extension.json.name");
  return {
    id: composeExtensionId(sourceId, name),
    secretSlots: optionalSecretSlotsField(
      isRecord(parsed.manifest) ? parsed.manifest.secretSlots : undefined,
      "extension.json.manifest.secretSlots",
    ),
  };
}

/**
 * Deep-parse a validated extension dump into a runtime manifest, resolving
 * declared contribution files and the pure-npm package.json `main` under
 * `directoryPath` (the install dir, or a registry content dir for catalog
 * display of not-yet-installed entries).
 */
export async function buildHostExtensionManifestFromDump(
  dump: MarketplaceExtensionDump,
  directoryPath?: string,
  options: { locale?: string | undefined } = {},
): Promise<HostExtensionManifest> {
  const manifest = await parseExtensionManifestFields(
    dump,
    options.locale,
    directoryPath
      ? {
          readRelativeTextFile: async (relativePath, fieldName) => {
            const targetPath = path.join(
              directoryPath,
              ...normalizeArchivePath(relativePath).split("/"),
            );
            try {
              return await readFile(targetPath, "utf8");
            } catch {
              throw new Error(
                `The file referenced by extension ${fieldName} does not exist: ${relativePath}`,
              );
            }
          },
          listRelativeChildDirectories: async (relativePath) => {
            const targetPath = path.join(
              directoryPath,
              ...normalizeArchivePath(relativePath).split("/"),
            );
            try {
              const entries = await readdir(targetPath, { withFileTypes: true });
              return entries
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
                .sort((left, right) => left.localeCompare(right));
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (code === "ENOENT" || code === "ENOTDIR") {
                return [];
              }
              throw error;
            }
          },
        }
      : {},
  );

  // package.json is pure npm; only its `main` module entry is read here.
  const main = directoryPath
    ? await readPackageJsonMain(path.join(directoryPath, "package.json"))
    : undefined;
  return main ? { ...manifest, main } : manifest;
}

async function readPackageJsonMain(packageJsonPath: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await readFile(packageJsonPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    return undefined;
  }
  const main = parsed.main;
  if (typeof main !== "string" || !main.trim()) {
    return undefined;
  }
  const trimmed = main.trim();
  assertSafeRelativePath(trimmed, "main");
  return trimmed;
}

async function parseExtensionManifestFields(
  dump: MarketplaceExtensionDump,
  locale: string | undefined,
  options: HostExtensionManifestParseOptions = {},
): Promise<HostExtensionManifest> {
  const text = (value: unknown, fieldName: string): string =>
    localizeExtensionText(dump, parseLocalizableText(value, fieldName), locale);
  const allLocaleTexts: ExtensionAllLocalesField = (
    value: unknown,
    fieldName: string,
  ): Record<string, string> => {
    const reference = parseLocalizableText(value, fieldName);
    const locales = new Set<string>([dump.defaultLocale, ...Object.keys(dump.messages ?? {})]);
    const resolved: Record<string, string> = {};
    for (const targetLocale of locales) {
      resolved[targetLocale] = localizeExtensionText(dump, reference, targetLocale);
    }
    return resolved;
  };
  const activationEvents = optionalActivationEventsField(
    dump.manifest.activationEvents,
    "manifest.activationEvents",
  );
  const requestedCapabilities = optionalRequestedCapabilitiesField(
    dump.manifest.requestedCapabilities,
    "manifest.requestedCapabilities",
  );
  const contributionPoints: HostExtensionContributionPointDefinition[] =
    dump.manifest.contributionPoints === undefined
      ? []
      : parseContributionPointDefinitions(
          dump.manifest.contributionPoints,
          "manifest.contributionPoints",
          text,
        );
  const contributes = await optionalContributionSetField(
    dump.manifest.contributes,
    options,
    "manifest.contributes",
    text,
    allLocaleTexts,
  );
  const settingsSchema = optionalSettingsSchemaField(
    dump.manifest.settingsSchema,
    "manifest.settingsSchema",
    text,
  );
  const secretSlots = optionalSecretSlotsField(dump.manifest.secretSlots, "manifest.secretSlots");
  const exportsDecl = parseManifestExports(dump.manifest.exports, "manifest.exports");
  const consumesDecl = normalizeManifestConsumes(dump.manifest.consumes, "manifest.consumes");
  assertNoSelfConsumption(exportsDecl, consumesDecl, "manifest");
  const supportedHosts = parseSupportedHosts(
    dump.manifest.supportedHosts,
    "manifest.supportedHosts",
  );
  const requiresExtensionSecretStorage = (contributes?.authorizations ?? []).some(
    (auth) => (auth.scope ?? "extension") !== "provider-instance" || auth.secretSlots.length > 0,
  );
  if (requiresExtensionSecretStorage && !requestedCapabilities.includes("secret-storage")) {
    throw new Error("Authorization contributions require the secret-storage capability.");
  }
  if (
    contributes?.modelCapabilities?.length &&
    (!requestedCapabilities.includes("models") || !requestedCapabilities.includes("sessions"))
  ) {
    throw new Error("Model capabilities require models and sessions access.");
  }
  const hasProviderContribution = (contributes?.providers?.length ?? 0) > 0;
  const hasProviderCapability = requestedCapabilities.includes("provider");
  if (hasProviderContribution && !hasProviderCapability) {
    throw new Error("Provider contributions require the provider capability.");
  }
  if (hasProviderCapability && !hasProviderContribution) {
    throw new Error("The provider capability requires contributes.providers.");
  }
  if (
    (hasProviderContribution || hasProviderCapability) &&
    activationEvents.includes("onStartup")
  ) {
    throw new Error('Provider extensions must not declare "onStartup" in activationEvents.');
  }
  for (const authorization of contributes?.authorizations ?? []) {
    for (const key of authorization.secretSlots) {
      if (!secretSlots.includes(key)) {
        throw new Error(
          `Authorization ${authorization.id} references an undeclared secret slot: ${key}`,
        );
      }
    }
  }

  for (const tab of contributes?.ui?.tabs ?? []) {
    if (
      tab.authorization &&
      !contributes?.authorizations?.some((item) => item.id === tab.authorization)
    )
      throw new Error(`Tab ${tab.id} references an undeclared authorization.`);
  }
  for (const provider of contributes?.providers ?? []) {
    if (provider.setupView) {
      if (!provider.connectForm) {
        throw new Error(`Provider ${provider.id} setupView requires connectForm to be declared.`);
      }
      if (!contributes?.ui?.views?.some((view) => view.id === provider.setupView)) {
        throw new Error(
          `Provider ${provider.id} setupView references an undeclared view: ${provider.setupView}`,
        );
      }
    }
    if (provider.authorization) {
      const auth = contributes?.authorizations?.find(
        (entry) => entry.id === provider.authorization,
      );
      if (!auth) {
        throw new Error(
          `Provider ${provider.id} references an undeclared authorization: ${provider.authorization}`,
        );
      }
      if ((auth.scope ?? "extension") !== "provider-instance") {
        throw new Error(
          `Provider ${provider.id} authorization "${provider.authorization}" must declare scope "provider-instance".`,
        );
      }
    }
  }

  // The declared-file check runs whenever the caller can read package files
  // (install, ZIP import, local catalog display); remote catalog entries
  // without local files are display-only and skip it.
  if (options.readRelativeTextFile) {
    await assertDeclaredInstructionContributionFiles(contributes, options, secretSlots);
  }

  return {
    schemaVersion: dump.schemaVersion,
    id: composeExtensionId(dump.sourceId, dump.name),
    sourceId: dump.sourceId,
    name: dump.name,
    displayName: text(dump.displayName, "extension.json.displayName"),
    ...(dump.icon ? { icon: dump.icon } : {}),
    version: dump.version,
    description: text(dump.description, "extension.json.description"),
    ...(dump.author ? { author: dump.author } : {}),
    ...(dump.category ? { category: dump.category } : {}),
    ...(dump.keywords?.length
      ? {
          keywords: dump.keywords.map((entry, index) =>
            text(entry, `extension.json.keywords[${index}]`),
          ),
        }
      : {}),
    ...(dump.homepage ? { homepage: dump.homepage } : {}),
    supportedHosts,
    ...(activationEvents.length > 0 ? { activationEvents } : {}),
    ...(requestedCapabilities.length > 0 ? { requestedCapabilities } : {}),
    ...(contributionPoints.length > 0 ? { contributionPoints } : {}),
    ...(contributes ? { contributes } : {}),
    ...(settingsSchema.length > 0 ? { settingsSchema } : {}),
    ...(secretSlots.length > 0 ? { secretSlots } : {}),
    ...(exportsDecl ? { exports: exportsDecl } : {}),
    ...(consumesDecl ? { consumes: consumesDecl } : {}),
  };
}

function optionalActivationEventsField(
  value: unknown,
  fieldName: string,
): HostExtensionActivationEventName[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldName} must be an array of strings.`);
  }

  const result: HostExtensionActivationEventName[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new Error(`Extension field ${fieldName} must be an array of strings.`);
    }
    const normalized = entry.trim() as HostExtensionActivationEventName;
    if (!SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS.includes(normalized)) {
      throw new Error(`Extension field ${fieldName} has an invalid value: ${entry}`);
    }
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }

  return result;
}

function optionalRequestedCapabilitiesField(
  value: unknown,
  fieldName: string,
): HostExtensionRequestedCapability[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldName} must be an array of strings.`);
  }

  const result: HostExtensionRequestedCapability[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new Error(`Extension field ${fieldName} must be an array of strings.`);
    }
    const normalized = entry.trim() as HostExtensionRequestedCapability;
    if (!SUPPORTED_HOST_EXTENSION_REQUESTED_CAPABILITIES.includes(normalized)) {
      throw new Error(`Extension field ${fieldName} has an invalid value: ${entry}`);
    }
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }

  return result;
}

async function optionalContributionSetField(
  value: unknown,
  options: HostExtensionManifestParseOptions,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): Promise<HostExtensionContributionSet | undefined> {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an object.`);
  }

  const authorizations = optionalAuthorizationsField(
    value.authorizations,
    `${fieldPrefix}.authorizations`,
    text,
  );
  const ui = optionalDesktopContributionSetField(
    value.ui,
    `${fieldPrefix}.ui`,
    text,
    allLocaleTexts,
  );
  for (const search of ui?.search ?? []) {
    if (search.authorization && !authorizations.some((item) => item.id === search.authorization)) {
      throw new Error(
        `Extension field ${fieldPrefix}.ui.search references an undeclared authorization: ${search.authorization}`,
      );
    }
  }
  const cli = await optionalCliContributionSetField(value.cli, options, `${fieldPrefix}.cli`);
  const providers = optionalProvidersField(
    value.providers,
    `${fieldPrefix}.providers`,
    text,
    allLocaleTexts,
  );
  const mcp =
    value.mcp === undefined
      ? []
      : parseMcpContributionPresentations(value.mcp, `${fieldPrefix}.mcp`, text);
  const modelCapabilities = parseModelCapabilities(
    value.modelCapabilities,
    `${fieldPrefix}.modelCapabilities`,
    mcp,
    text,
    allLocaleTexts,
  );
  const hooks =
    value.hooks === undefined
      ? []
      : parseHookContributionPresentations(value.hooks, `${fieldPrefix}.hooks`, text);
  const skills =
    value.skills === undefined
      ? []
      : parseSkillContributionPresentations(value.skills, `${fieldPrefix}.skills`, text);
  const rules =
    value.rules === undefined
      ? undefined
      : parseRuleContributionPresentation(value.rules, `${fieldPrefix}.rules`, text);
  const custom = optionalCustomContributionsField(value, fieldPrefix, text);
  if (
    authorizations.length === 0 &&
    !ui &&
    !cli &&
    providers.length === 0 &&
    mcp.length === 0 &&
    hooks.length === 0 &&
    skills.length === 0 &&
    !rules &&
    !custom
  ) {
    return undefined;
  }

  return {
    ...(authorizations.length > 0 ? { authorizations } : {}),
    ...(ui ? { ui } : {}),
    ...(cli ? { cli } : {}),
    ...(providers.length > 0 ? { providers } : {}),
    ...(modelCapabilities.length ? { modelCapabilities } : {}),
    ...(mcp.length > 0 ? { mcp } : {}),
    ...(hooks.length > 0 ? { hooks } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(rules ? { rules } : {}),
    ...(custom ? { custom } : {}),
  };
}

function optionalCustomContributionsField(
  contributesRecord: Record<string, unknown>,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): Record<string, HostExtensionCustomContributionValue> | undefined {
  const custom: Record<string, HostExtensionCustomContributionValue> = {};
  for (const [key, entryValue] of Object.entries(contributesRecord)) {
    if (!key.includes(".")) {
      continue;
    }
    if (!isContributionPointId(key)) {
      throw new Error(
        `Extension field ${fieldPrefix}["${key}"] has an invalid contribution point id: ${key}`,
      );
    }
    if (entryValue === undefined) {
      continue;
    }
    custom[key] = parseCustomContributionValue(entryValue, `${fieldPrefix}["${key}"]`, text);
  }
  return Object.keys(custom).length > 0 ? custom : undefined;
}

function parseCustomContributionValue(
  value: unknown,
  fieldName: string,
  text: ExtensionLocalizedField,
): HostExtensionCustomContributionValue {
  if (value === true) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const itemField = `${fieldName}[${index}]`;
      if (!isRecord(item)) {
        throw new Error(`Extension field ${itemField} must be an object.`);
      }
      return parseCustomContributionEntryRecord(item, itemField, text);
    });
  }
  if (isRecord(value)) {
    return parseCustomContributionEntryRecord(value, fieldName, text);
  }
  throw new Error(`Extension field ${fieldName} must be true, an object, or an array of objects.`);
}

const FORBIDDEN_CUSTOM_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function defineSafeDataProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function parseCustomContributionEntryRecord(
  record: Record<string, unknown>,
  fieldName: string,
  text: ExtensionLocalizedField,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(record)) {
    if (FORBIDDEN_CUSTOM_OBJECT_KEYS.has(key)) {
      throw new Error(`Extension field ${fieldName} must not contain forbidden property "${key}".`);
    }
    if (entryValue === undefined) {
      continue;
    }
    if (key === "displayName") {
      defineSafeDataProperty(result, key, text(entryValue, `${fieldName}.displayName`));
    } else if (key === "description") {
      defineSafeDataProperty(result, key, text(entryValue, `${fieldName}.description`));
    } else if (key === "icon") {
      defineSafeDataProperty(result, key, parseDesktopTabIcon(entryValue, `${fieldName}.icon`));
    } else {
      defineSafeDataProperty(
        result,
        key,
        localizeCustomContributionPayload(entryValue, `${fieldName}.${key}`, text),
      );
    }
  }
  return result;
}

function localizeCustomContributionPayload(
  value: unknown,
  fieldName: string,
  text: ExtensionLocalizedField,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      localizeCustomContributionPayload(item, `${fieldName}[${index}]`, text),
    );
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "message" && typeof value.message === "string") {
      return text(value, fieldName);
    }
    const localized: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (FORBIDDEN_CUSTOM_OBJECT_KEYS.has(key)) {
        throw new Error(
          `Extension field ${fieldName} must not contain forbidden property "${key}".`,
        );
      }
      if (entryValue === undefined) {
        continue;
      }
      defineSafeDataProperty(
        localized,
        key,
        localizeCustomContributionPayload(entryValue, `${fieldName}.${key}`, text),
      );
    }
    return localized;
  }
  return value;
}

/** Collect every `{ type: "file", path }` icon declared in `contributionPoints` or custom `contributes`. */
export function collectManifestContributionPointFileIcons(
  manifest: Pick<HostExtensionManifest, "contributionPoints" | "contributes">,
): Array<{ type: "file"; path: string; monochrome?: boolean }> {
  const icons: Array<{ type: "file"; path: string; monochrome?: boolean }> = [];
  const pushIcon = (icon: unknown): void => {
    if (isRecord(icon) && icon.type === "file" && typeof icon.path === "string" && icon.path) {
      icons.push({
        type: "file",
        path: icon.path,
        ...(icon.monochrome === true ? { monochrome: true } : {}),
      });
    }
  };
  for (const point of manifest.contributionPoints ?? []) {
    pushIcon(point.icon);
  }
  for (const value of Object.values(manifest.contributes?.custom ?? {})) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (isRecord(entry) && Object.hasOwn(entry, "icon")) {
          pushIcon(entry.icon);
        }
      }
    } else if (isRecord(value) && Object.hasOwn(value, "icon")) {
      pushIcon(value.icon);
    }
  }
  return icons;
}

function assertNoSchemaReferences(value: unknown, fieldName: string): void {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertNoSchemaReferences(entry, `${fieldName}[${index}]`);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === "$ref") {
      throw new Error(`Extension field ${fieldName} must be self-contained and cannot use $ref.`);
    }
    assertNoSchemaReferences(entry, `${fieldName}.${key}`);
  }
}

function optionalAuthorizationsField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionAuthorizationDefinition[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }
  const authorizations = value.map((entry, index) => {
    const field = `${fieldPrefix}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${field} must be an object.`);
    }
    const id = stringField(entry.id, `${field}.id`);
    const action = stringField(entry.action, `${field}.action`);
    if (!EXTENSION_FIELD_KEY_PATTERN.test(id) || !EXTENSION_FIELD_KEY_PATTERN.test(action)) {
      throw new Error(`Extension field ${field} has an invalid id or action.`);
    }
    const scope = optionalEnumField(
      entry.scope,
      `${field}.scope`,
      SUPPORTED_HOST_EXTENSION_AUTHORIZATION_SCOPES,
    );
    const secretSlots = optionalSecretSlotsField(entry.secretSlots, `${field}.secretSlots`);
    if (scope !== "provider-instance" && secretSlots.length === 0) {
      throw new Error(`Extension field ${field}.secretSlots must not be empty.`);
    }
    return {
      id,
      displayName: text(entry.displayName, `${field}.displayName`),
      action,
      secretSlots,
      ...(scope ? { scope } : {}),
    };
  });
  if (new Set(authorizations.map((entry) => entry.id)).size !== authorizations.length) {
    throw new Error(`Extension field ${fieldPrefix} must not contain duplicate ids.`);
  }
  return authorizations;
}

function optionalProvidersField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): HostExtensionProviderContribution[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }
  const providers = value.map((entry, index) =>
    parseProviderContribution(entry, `${fieldPrefix}[${index}]`, text, allLocaleTexts),
  );
  if (new Set(providers.map((entry) => entry.id)).size !== providers.length) {
    throw new Error(`Extension field ${fieldPrefix} must not contain duplicate ids.`);
  }
  return providers;
}

const PROVIDER_BUILTIN_TOOL_PATH_PATTERN = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/u;

function parseToolHeadlines(
  headline: unknown,
  entryField: string,
  allLocaleTexts: ExtensionAllLocalesField,
): LocalizedToolCardHeadlines {
  if (!isRecord(headline)) {
    throw new Error(`Extension field ${entryField}.headline must be an object.`);
  }
  const defaultByLocale = allLocaleTexts(headline.default, `${entryField}.headline.default`);
  const runningByLocale =
    headline.running === undefined
      ? undefined
      : allLocaleTexts(headline.running, `${entryField}.headline.running`);
  const succeededByLocale =
    headline.succeeded === undefined
      ? undefined
      : allLocaleTexts(headline.succeeded, `${entryField}.headline.succeeded`);

  const headlines: LocalizedToolCardHeadlines = {};
  for (const [loc, defaultText] of Object.entries(defaultByLocale)) {
    const base = defaultText.trim();
    if (!base) {
      throw new Error(
        `Extension field ${entryField}.headline.default must be non-empty for locale ${loc}.`,
      );
    }
    const running = runningByLocale?.[loc]?.trim();
    const succeeded = succeededByLocale?.[loc]?.trim();
    const copy: ToolCardHeadlineCopy = {
      default: base,
      ...(running && running !== base ? { running } : {}),
      ...(succeeded && succeeded !== base ? { succeeded } : {}),
    };
    headlines[loc] = copy;
  }

  return headlines;
}

function extensionModelCapabilityId(value: unknown, field: string): string {
  if (!isModelCapability(value) || isCoreModelCapability(value)) {
    throw new Error(`Invalid extension model capability in ${field}.`);
  }
  return value;
}

function parseModelCapabilities(
  value: unknown,
  field: string,
  servers: readonly { name: string; transport: string }[],
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): ModelCapabilityDefinition[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Extension field ${field} must be an array.`);
  const ids = new Set<string>();
  const tools = new Set<string>();
  return value.map((entry, index) => {
    const path = `${field}[${index}]`;
    if (!isRecord(entry) || !isRecord(entry.tool)) throw new Error(`Missing ${path}.tool.`);
    const id = extensionModelCapabilityId(entry.id, `${path}.id`);
    const server = stringField(entry.tool.server, `${path}.tool.server`);
    const name = stringField(entry.tool.name, `${path}.tool.name`);
    if (
      !servers.some((item) => item.name === server && item.transport === "extension") ||
      !EXTENSION_SECRET_SLOT_KEY_PATTERN.test(name)
    ) {
      throw new Error(`${path}.tool must reference an extension MCP server and tool.`);
    }
    const key = `${server}\0${name}`;
    if (ids.has(id) || tools.has(key))
      throw new Error(`Duplicate model capability or tool at ${path}.`);
    ids.add(id);
    tools.add(key);
    let referenceImages: ModelCapabilityDefinition["referenceImages"];
    if (entry.referenceImages !== undefined) {
      const refs = entry.referenceImages;
      if (
        !isRecord(refs) ||
        typeof refs.argument !== "string" ||
        !/^[a-z][a-z_0-9]*$/u.test(refs.argument) ||
        ["prompt", "model", "constructor", "prototype"].includes(refs.argument) ||
        typeof refs.maxItems !== "number" ||
        !Number.isSafeInteger(refs.maxItems) ||
        refs.maxItems < 1
      ) {
        throw new Error(`Invalid ${path}.referenceImages.`);
      }
      referenceImages = { argument: refs.argument, maxItems: refs.maxItems };
    }
    const optionsSchema =
      entry.optionsSchema === undefined
        ? undefined
        : parseProviderConfigSchema(entry.optionsSchema, `${path}.optionsSchema`);
    for (const reserved of ["prompt", "model", referenceImages?.argument]) {
      if (reserved && optionsSchema?.properties?.[reserved] !== undefined) {
        throw new Error(`Reserved model tool argument ${reserved} at ${path}.`);
      }
    }
    return {
      id,
      displayName: text(entry.displayName, `${path}.displayName`),
      description: text(entry.description, `${path}.description`),
      output: enumField(entry.output, `${path}.output`, ["image", "video"] as const),
      tool: { server, name },
      headlines: parseToolHeadlines(entry.headline, path, allLocaleTexts),
      ...(optionsSchema ? { optionsSchema } : {}),
      ...(referenceImages ? { referenceImages } : {}),
    };
  });
}

function parseProviderModelCapabilities(
  value: unknown,
  field: string,
): Record<string, ProviderModelCapabilityBinding> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value))
    throw new Error(`Extension field ${field} must map capability IDs to bindings.`);
  const owners: Record<string, ProviderModelCapabilityBinding> = {};
  for (const [key, raw] of Object.entries(value)) {
    const id = extensionModelCapabilityId(key, field);
    const path = `${field}.${key}`;
    if (!isRecord(raw)) throw new Error(`Invalid model capability binding at ${path}.`);
    const extensionId = stringField(raw.extensionId, `${path}.extensionId`);
    // User-added marketplaces use case-sensitive base64url locator IDs.
    const [sourceId, name, extra] = extensionId.split("/");
    if (
      !sourceId ||
      !/^[A-Za-z0-9_-]+$/u.test(sourceId) ||
      !name ||
      !MARKETPLACE_EXTENSION_NAME_PATTERN.test(name) ||
      extra !== undefined
    ) {
      throw new Error(`Invalid owner of ${path}. Expected source/name.`);
    }
    if (
      !Array.isArray(raw.options) ||
      !raw.options.every(
        (key) =>
          typeof key === "string" &&
          /^[a-z][A-Za-z0-9_]*$/u.test(key) &&
          !["constructor", "prototype", "model", "prompt"].includes(key),
      )
    ) {
      throw new Error(`${path}.options must be an array of option names.`);
    }
    const { maxReferenceImages } = raw;
    if (
      maxReferenceImages !== undefined &&
      (typeof maxReferenceImages !== "number" ||
        !Number.isSafeInteger(maxReferenceImages) ||
        maxReferenceImages < 1)
    ) {
      throw new Error(`${path}.maxReferenceImages must be a positive integer.`);
    }
    owners[id] = {
      extensionId,
      options: [...new Set<string>(raw.options)],
      ...(maxReferenceImages ? { maxReferenceImages } : {}),
    };
  }
  return Object.keys(owners).length ? owners : undefined;
}

function parseProviderBuiltinTools(
  value: unknown,
  fieldPrefix: string,
  allLocaleTexts: ExtensionAllLocalesField,
): Record<string, ProviderBuiltinToolDeclaration> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an object.`);
  }
  const result: Record<string, ProviderBuiltinToolDeclaration> = {};
  let count = 0;
  for (const [toolName, rawEntry] of Object.entries(value)) {
    const trimmedName = toolName.trim();
    if (!trimmedName || !EXTENSION_SECRET_SLOT_KEY_PATTERN.test(trimmedName)) {
      throw new Error(`Extension field ${fieldPrefix} has invalid tool name: ${toolName}`);
    }
    const entryField = `${fieldPrefix}.${trimmedName}`;
    if (!isRecord(rawEntry)) {
      throw new Error(`Extension field ${entryField} must be an object.`);
    }
    const headlines = parseToolHeadlines(rawEntry.headline, entryField, allLocaleTexts);
    let detailArguments: string[] | undefined;
    if (rawEntry.detailArguments !== undefined) {
      if (!Array.isArray(rawEntry.detailArguments)) {
        throw new Error(`Extension field ${entryField}.detailArguments must be an array.`);
      }
      detailArguments = rawEntry.detailArguments.map((item, idx) => {
        const pathValue = stringField(item, `${entryField}.detailArguments[${idx}]`);
        if (!PROVIDER_BUILTIN_TOOL_PATH_PATTERN.test(pathValue)) {
          throw new Error(
            `Extension field ${entryField}.detailArguments[${idx}] is invalid: ${pathValue}`,
          );
        }
        return pathValue;
      });
    }

    if (rawEntry.matchPrefix !== undefined && typeof rawEntry.matchPrefix !== "boolean") {
      throw new Error(`Extension field ${entryField}.matchPrefix must be a boolean.`);
    }

    result[trimmedName] = {
      headlines,
      ...(detailArguments && detailArguments.length > 0 ? { detailArguments } : {}),
      ...(rawEntry.matchPrefix === true ? { matchPrefix: true } : {}),
    };
    count += 1;
  }
  return count > 0 ? result : undefined;
}

function parseProviderContribution(
  value: unknown,
  field: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): HostExtensionProviderContribution {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${field} must be an object.`);
  }
  const id = stringField(value.id, `${field}.id`);
  if (!EXTENSION_FIELD_KEY_PATTERN.test(id)) {
    throw new Error(`Extension field ${field}.id is invalid: ${id}`);
  }
  const displayName = text(value.displayName, `${field}.displayName`);
  const icon = parseProviderFileIcon(value.icon, `${field}.icon`);
  if (value.featured !== undefined && typeof value.featured !== "boolean") {
    throw new Error(`Extension field ${field}.featured must be a boolean.`);
  }
  const featured = value.featured;

  const modelCapabilities = parseProviderModelCapabilities(
    value.modelCapabilities,
    `${field}.modelCapabilities`,
  );
  if (
    !Array.isArray(value.capabilities) ||
    (!modelCapabilities && value.capabilities.length === 0)
  ) {
    throw new Error(`Extension field ${field}.capabilities must be a non-empty array.`);
  }
  const capabilities: ProviderManifestCapability[] = [];
  for (const [capIndex, rawCap] of value.capabilities.entries()) {
    const cap = enumField(
      rawCap,
      `${field}.capabilities[${capIndex}]`,
      PROVIDER_MANIFEST_CAPABILITIES,
    );
    if (!capabilities.includes(cap)) {
      capabilities.push(cap);
    }
  }

  if (!isRecord(value.models)) {
    throw new Error(`Extension field ${field}.models must be an object.`);
  }
  if (typeof value.models.catalog !== "boolean") {
    throw new Error(`Extension field ${field}.models.catalog must be a boolean.`);
  }
  if (typeof value.models.manual !== "boolean") {
    throw new Error(`Extension field ${field}.models.manual must be a boolean.`);
  }
  const models = { catalog: value.models.catalog, manual: value.models.manual };

  const credentialSlots = parseProviderCredentialSlots(
    value.credentialSlots,
    `${field}.credentialSlots`,
  );

  const configSchema =
    value.configSchema !== undefined
      ? parseProviderConfigSchema(value.configSchema, `${field}.configSchema`)
      : undefined;

  const connectForm = parseProviderConnectForm(value.connectForm, `${field}.connectForm`, text);
  const builtinTools = parseProviderBuiltinTools(
    value.builtinTools,
    `${field}.builtinTools`,
    allLocaleTexts,
  );
  const authorization = optionalStringField(value.authorization);
  const setupView = optionalStringField(value.setupView);
  const catalogTtl = parseCatalogTtlField(value.catalogTtl, `${field}.catalogTtl`);

  return {
    id,
    displayName,
    icon,
    ...(featured !== undefined ? { featured } : {}),
    capabilities,
    ...(modelCapabilities ? { modelCapabilities } : {}),
    models,
    credentialSlots,
    ...(configSchema ? { configSchema } : {}),
    connectForm,
    ...(builtinTools ? { builtinTools } : {}),
    ...(authorization ? { authorization } : {}),
    ...(setupView ? { setupView } : {}),
    ...(catalogTtl !== undefined ? { catalogTtl } : {}),
  };
}

function parseCatalogTtlField(value: unknown, field: string): string | number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "number") {
    return optionalPositiveNumberField(value, field);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/iu.exec(trimmed);
    if (match && Number(match[1]) > 0) {
      return trimmed;
    }
    throw new Error(
      `Extension field ${field} must be a positive duration string (e.g. "24h") or number.`,
    );
  }
  throw new Error(
    `Extension field ${field} must be a positive duration string (e.g. "24h") or number.`,
  );
}

function parseProviderFileIcon(
  value: unknown,
  fieldPrefix: string,
): { type: "file"; path: string; monochrome?: boolean } {
  const icon = parseDesktopTabIcon(value, fieldPrefix);
  if (icon.type !== "file") {
    throw new Error(`Extension field ${fieldPrefix}.type must be "file".`);
  }
  return icon;
}

function parseProviderCredentialSlots(
  value: unknown,
  fieldPrefix: string,
): ProviderCredentialSlotDeclaration[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }
  const slots = value.map((entry, index) => {
    const field = `${fieldPrefix}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${field} must be an object.`);
    }
    const key = stringField(entry.key, `${field}.key`);
    if (!EXTENSION_SECRET_SLOT_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid provider credential slot key: ${key}`);
    }
    const envHint = optionalStringField(entry.envHint);
    if (entry.required !== undefined && typeof entry.required !== "boolean") {
      throw new Error(`Extension field ${field}.required must be a boolean.`);
    }
    return {
      key,
      ...(envHint ? { envHint } : {}),
      ...(entry.required !== undefined ? { required: entry.required } : {}),
    };
  });
  if (new Set(slots.map((slot) => slot.key)).size !== slots.length) {
    throw new Error(`Extension field ${fieldPrefix} must not contain duplicate slot keys.`);
  }
  return slots;
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isJsonValue(value: unknown): value is JsonValue {
  if (isJsonPrimitive(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((entry) => isJsonValue(entry));
  }
  if (isRecord(value)) {
    return Object.values(value).every((entry) => entry === undefined || isJsonValue(entry));
  }
  return false;
}

const PROVIDER_CONFIG_SCHEMA_PROPERTY_TYPES = [
  "string",
  "boolean",
  "number",
  "integer",
  "object",
  "array",
] as const satisfies readonly ProviderConfigSchemaProperty["type"][];

const PROVIDER_CONFIG_SCHEMA_FORMATS = ["uri", "url"] as const;

function parseProviderConfigSchemaProperty(
  value: unknown,
  field: string,
): ProviderConfigSchemaProperty {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${field} must be an object.`);
  }
  const type = enumField(value.type, `${field}.type`, PROVIDER_CONFIG_SCHEMA_PROPERTY_TYPES);
  let enumValues: JsonPrimitive[] | undefined;
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || !value.enum.every((entry) => isJsonPrimitive(entry))) {
      throw new Error(`Extension field ${field}.enum must be an array of JSON primitives.`);
    }
    enumValues = [...value.enum];
  }
  let defaultValue: JsonValue | undefined;
  if (value.default !== undefined) {
    if (!isJsonValue(value.default)) {
      throw new Error(`Extension field ${field}.default must be a JSON value.`);
    }
    defaultValue = value.default;
  }
  let minLength: number | undefined;
  if (value.minLength !== undefined) {
    if (
      typeof value.minLength !== "number" ||
      !Number.isInteger(value.minLength) ||
      value.minLength < 0
    ) {
      throw new Error(`Extension field ${field}.minLength must be a non-negative integer.`);
    }
    minLength = value.minLength;
  }
  let maxLength: number | undefined;
  if (value.maxLength !== undefined) {
    if (
      typeof value.maxLength !== "number" ||
      !Number.isInteger(value.maxLength) ||
      value.maxLength < 0
    ) {
      throw new Error(`Extension field ${field}.maxLength must be a non-negative integer.`);
    }
    maxLength = value.maxLength;
  }
  let minimum: number | undefined;
  if (value.minimum !== undefined) {
    if (typeof value.minimum !== "number" || !Number.isFinite(value.minimum)) {
      throw new Error(`Extension field ${field}.minimum must be a finite number.`);
    }
    minimum = value.minimum;
  }
  let maximum: number | undefined;
  if (value.maximum !== undefined) {
    if (typeof value.maximum !== "number" || !Number.isFinite(value.maximum)) {
      throw new Error(`Extension field ${field}.maximum must be a finite number.`);
    }
    maximum = value.maximum;
  }
  let pattern: string | undefined;
  if (value.pattern !== undefined) {
    if (typeof value.pattern !== "string") {
      throw new Error(`Extension field ${field}.pattern must be a string.`);
    }
    pattern = value.pattern;
  }
  const format = optionalEnumField(value.format, `${field}.format`, PROVIDER_CONFIG_SCHEMA_FORMATS);
  let additionalProperties: boolean | ProviderConfigSchemaProperty | undefined;
  if (value.additionalProperties !== undefined) {
    if (typeof value.additionalProperties === "boolean") {
      additionalProperties = value.additionalProperties;
    } else if (isRecord(value.additionalProperties)) {
      additionalProperties = parseProviderConfigSchemaProperty(
        value.additionalProperties,
        `${field}.additionalProperties`,
      );
    } else {
      throw new Error(
        `Extension field ${field}.additionalProperties must be a boolean or property schema.`,
      );
    }
  }
  return {
    type,
    ...(value.description !== undefined
      ? { description: stringField(value.description, `${field}.description`) }
      : {}),
    ...(enumValues !== undefined ? { enum: enumValues } : {}),
    ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {}),
    ...(pattern !== undefined ? { pattern } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {}),
  };
}

function parseProviderConfigSchema(value: unknown, field: string): ProviderConfigSchema {
  const rawSchema = schemaField(value, field);
  if (rawSchema.type !== "object") {
    throw new Error(`Extension field ${field}.type must be "object".`);
  }
  assertNoSchemaReferences(rawSchema, field);

  let properties: Record<string, ProviderConfigSchemaProperty> | undefined;
  if (rawSchema.properties !== undefined) {
    if (!isRecord(rawSchema.properties)) {
      throw new Error(`Extension field ${field}.properties must be an object.`);
    }
    properties = {};
    for (const [key, entry] of Object.entries(rawSchema.properties)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new Error(`Extension field ${field}.properties.${key} uses a forbidden key.`);
      }
      properties[key] = parseProviderConfigSchemaProperty(entry, `${field}.properties.${key}`);
    }
  }

  let required: string[] | undefined;
  if (rawSchema.required !== undefined) {
    if (!Array.isArray(rawSchema.required)) {
      throw new Error(`Extension field ${field}.required must be an array.`);
    }
    required = rawSchema.required.map((entry, index) =>
      stringField(entry, `${field}.required[${index}]`),
    );
  }

  let additionalProperties: boolean | undefined;
  if (rawSchema.additionalProperties !== undefined) {
    if (typeof rawSchema.additionalProperties !== "boolean") {
      throw new Error(`Extension field ${field}.additionalProperties must be a boolean.`);
    }
    additionalProperties = rawSchema.additionalProperties;
  }

  return {
    type: "object",
    ...(properties !== undefined ? { properties } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {}),
  };
}

function parseModelControls(value: unknown, field: string) {
  if (!isRecord(value)) throw new Error(`Extension field ${field} must be an object.`);
  const thinking = enumField(value.thinking, `${field}.thinking`, ["effort", "switch"] as const);
  if (value.efforts === undefined) return { thinking };
  if (!Array.isArray(value.efforts)) {
    throw new Error(`Extension field ${field}.efforts must be an array.`);
  }
  const levels = EFFORT_TOKENS.filter((token) => token !== "default");
  const efforts = value.efforts.map((token, index) =>
    enumField(token, `${field}.efforts[${index}]`, levels),
  );
  return { thinking, efforts };
}

function parseProviderConnectForm(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionConnectForm {
  if (!isRecord(value) || !Array.isArray(value.fields)) {
    throw new Error(`Extension field ${fieldPrefix} must be an object with a fields array.`);
  }
  const fields: HostExtensionConnectFormField[] = value.fields.map((entry, index) => {
    const field = `${fieldPrefix}.fields[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${field} must be an object.`);
    }
    const key = stringField(entry.key, `${field}.key`);
    if (!EXTENSION_SECRET_SLOT_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid connectForm field key: ${key}`);
    }
    const kind = enumField(entry.kind, `${field}.kind`, CONNECT_FORM_FIELD_KINDS);
    const target = enumField(entry.target, `${field}.target`, ["config", "credential"] as const);
    const label = text(entry.label, `${field}.label`);
    const description =
      entry.description === undefined ? undefined : text(entry.description, `${field}.description`);
    const placeholder =
      entry.placeholder === undefined ? undefined : text(entry.placeholder, `${field}.placeholder`);
    if (entry.required !== undefined && typeof entry.required !== "boolean") {
      throw new Error(`Extension field ${field}.required must be a boolean.`);
    }
    if (entry.default !== undefined && !isJsonPrimitive(entry.default)) {
      throw new Error(`Extension field ${field}.default must be a JSON primitive.`);
    }
    let options: HostExtensionConnectFormSelectOption[] | undefined;
    if (entry.options !== undefined) {
      if (!Array.isArray(entry.options)) {
        throw new Error(`Extension field ${field}.options must be an array.`);
      }
      options = entry.options.map((opt, optIndex) => {
        const optField = `${field}.options[${optIndex}]`;
        if (!isRecord(opt)) {
          throw new Error(`Extension field ${optField} must be an object.`);
        }
        return {
          value: stringField(opt.value, `${optField}.value`),
          label: text(opt.label, `${optField}.label`),
          ...(opt.modelControls === undefined
            ? {}
            : {
                modelControls: parseModelControls(opt.modelControls, `${optField}.modelControls`),
              }),
          ...(opt.description === undefined
            ? {}
            : { description: text(opt.description, `${optField}.description`) }),
        };
      });
    }
    const helpUrl = optionalStringField(entry.helpUrl);
    const envHint = optionalStringField(entry.envHint);
    let visibleWhen: ConnectFormVisibleWhen | undefined;
    if (entry.visibleWhen !== undefined) {
      if (!isRecord(entry.visibleWhen)) {
        throw new Error(`Extension field ${field}.visibleWhen must be an object.`);
      }
      const refField = stringField(entry.visibleWhen.field, `${field}.visibleWhen.field`);
      if (entry.visibleWhen.equals !== undefined && !isJsonPrimitive(entry.visibleWhen.equals)) {
        throw new Error(`Extension field ${field}.visibleWhen.equals must be a JSON primitive.`);
      }
      if (
        entry.visibleWhen.in !== undefined &&
        (!Array.isArray(entry.visibleWhen.in) || !entry.visibleWhen.in.every(isJsonPrimitive))
      ) {
        throw new Error(
          `Extension field ${field}.visibleWhen.in must be an array of JSON primitives.`,
        );
      }
      visibleWhen = {
        field: refField,
        ...(entry.visibleWhen.equals !== undefined ? { equals: entry.visibleWhen.equals } : {}),
        ...(entry.visibleWhen.in !== undefined
          ? { in: entry.visibleWhen.in as JsonPrimitive[] }
          : {}),
      };
    }
    return {
      key,
      kind,
      target,
      label,
      ...(description ? { description } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(entry.required !== undefined ? { required: entry.required } : {}),
      ...(entry.default !== undefined ? { default: entry.default } : {}),
      ...(options ? { options } : {}),
      ...(helpUrl ? { helpUrl } : {}),
      ...(visibleWhen ? { visibleWhen } : {}),
      ...(envHint ? { envHint } : {}),
    };
  });
  if (value.modelProtocolField === undefined) return { fields };
  const modelProtocolField = stringField(
    value.modelProtocolField,
    `${fieldPrefix}.modelProtocolField`,
  );
  const protocol = fields.find((field) => field.key === modelProtocolField);
  if (protocol?.target !== "config" || protocol.kind !== "select" || !protocol.options?.length) {
    throw new Error(
      `Extension field ${fieldPrefix}.modelProtocolField must reference a config select with options.`,
    );
  }
  return { fields, modelProtocolField };
}

function optionalDesktopContributionSetField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): HostExtensionDesktopContributionSet | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const css = optionalDesktopCssDefinitionsField(value.css, `${fieldPrefix}.css`);
  const settingsPage = optionalDesktopSettingsPageDefinitionField(
    value.settingsPage,
    `${fieldPrefix}.settingsPage`,
    text,
  );
  const views = optionalDesktopViewDefinitionsField(value.views, `${fieldPrefix}.views`, text);
  const pages = parseDesktopPages(value.pages, `${fieldPrefix}.pages`, "page", text);
  const tabs = parseDesktopPages(value.tabs, `${fieldPrefix}.tabs`, "tab", text);
  const linkHandlers: HostExtensionDesktopLinkHandlerDefinition[] = Array.isArray(
    value.linkHandlers,
  )
    ? value.linkHandlers.map((entry, index) => {
        if (!isRecord(entry)) throw new Error("Invalid Desktop link handler.");
        const id = stringField(entry.id, `${fieldPrefix}.linkHandlers[${index}].id`);
        const tab = stringField(entry.tab, `${fieldPrefix}.linkHandlers[${index}].tab`);
        if (!EXTENSION_FIELD_KEY_PATTERN.test(id) || !tabs.some((item) => item.id === tab))
          throw new Error("Link handlers require a valid id and declared tab.");
        if (!Array.isArray(entry.origins) || entry.origins.length === 0)
          throw new Error("Link handlers require URL origins.");
        const origins = entry.origins.map((originValue) => {
          if (typeof originValue !== "string") throw new Error("Invalid link origin.");
          if (LINK_HANDLER_SCHEME_WILDCARDS.has(originValue)) return originValue;
          const url = new URL(originValue);
          if (!["http:", "https:"].includes(url.protocol) || url.origin !== originValue)
            throw new Error(
              "Link origins must be exact HTTP(S) origins or http://* / https://* wildcards.",
            );
          return originValue;
        });
        return { id, tab, origins };
      })
    : [];
  if (new Set(linkHandlers.map((item) => item.id)).size !== linkHandlers.length)
    throw new Error("Duplicate link handler id.");
  const search = parseSearchDefinitions(
    value.search,
    `${fieldPrefix}.search`,
    text,
    allLocaleTexts,
  );
  if (
    css.length === 0 &&
    !settingsPage &&
    views.length === 0 &&
    pages.length === 0 &&
    tabs.length === 0 &&
    linkHandlers.length === 0 &&
    search.length === 0
  ) {
    return undefined;
  }

  return {
    ...(css.length > 0 ? { css } : {}),
    ...(settingsPage ? { settingsPage } : {}),
    ...(views.length > 0 ? { views } : {}),
    ...(pages.length > 0 ? { pages } : {}),
    ...(tabs.length > 0 ? { tabs } : {}),
    ...(linkHandlers.length > 0 ? { linkHandlers } : {}),
    ...(search.length > 0 ? { search } : {}),
  };
}

function parseSearchDefinitions(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): HostExtensionSearchDefinition[] {
  return parseIdentifiedRecords(value, fieldPrefix, (entry, field, id) => {
    const optionalText = (key: string) =>
      entry[key] === undefined ? {} : { [key]: text(entry[key], `${field}.${key}`) };
    const tab = optionalEnumField(entry.tab, `${field}.tab`, SUPPORTED_HOST_EXTENSION_SEARCH_TABS);
    const authorization = optionalStringField(entry.authorization);
    return {
      id,
      name: text(entry.name, `${field}.name`),
      ...optionalText("description"),
      ...optionalText("placeholder"),
      ...optionalText("emptyMessage"),
      ...(entry.icon === undefined
        ? {}
        : { icon: parseDesktopTabIcon(entry.icon, `${field}.icon`) }),
      ...(tab ? { tab } : {}),
      ...(authorization ? { authorization } : {}),
      ...(entry.items === undefined
        ? {}
        : { items: parseSearchItems(entry.items, `${field}.items`, text, allLocaleTexts) }),
    };
  });
}

function parseSearchItems(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
  allLocaleTexts: ExtensionAllLocalesField,
): HostExtensionSearchItemDefinition[] {
  return parseIdentifiedRecords(value, fieldPrefix, (entry, field, id) => {
    if (entry.keywords !== undefined && !Array.isArray(entry.keywords)) {
      throw new Error(`Extension field ${field}.keywords must be an array.`);
    }
    if (entry.submenu !== undefined && !isRecord(entry.submenu)) {
      throw new Error(`Extension field ${field}.submenu must be an object.`);
    }
    const searchable: [unknown, string][] = [
      [entry.title, `${field}.title`],
      ...(entry.description === undefined
        ? []
        : [[entry.description, `${field}.description`] as [unknown, string]]),
      ...(entry.keywords ?? []).map((keyword, index): [unknown, string] => [
        keyword,
        `${field}.keywords[${index}]`,
      ]),
    ];
    const searchText = new Set(
      searchable.flatMap(([source, name]) => [
        text(source, name),
        allLocaleTexts(source, name)["en-US"],
      ]),
    );
    return {
      id,
      title: text(entry.title, `${field}.title`),
      ...(entry.description === undefined
        ? {}
        : { description: text(entry.description, `${field}.description`) }),
      ...(entry.icon === undefined
        ? {}
        : { icon: parseDesktopTabIcon(entry.icon, `${field}.icon`) }),
      ...(entry.submenu
        ? {
            submenu:
              entry.submenu.placeholder === undefined
                ? {}
                : { placeholder: text(entry.submenu.placeholder, `${field}.submenu.placeholder`) },
          }
        : {}),
      ...(entry.suggested === true ? { suggested: true } : {}),
      searchText: [...searchText].filter(Boolean).join(" "),
    };
  });
}

function parseIdentifiedRecords<T>(
  value: unknown,
  fieldPrefix: string,
  parse: (entry: Record<string, unknown>, field: string, id: string) => T,
): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const field = `${fieldPrefix}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${field} must be an object.`);
    }
    const id = stringField(entry.id, `${field}.id`);
    if (!EXTENSION_FIELD_KEY_PATTERN.test(id)) {
      throw new Error(`Extension field ${field}.id is invalid: ${id}`);
    }
    if (seen.has(id)) {
      throw new Error(`Extension field ${fieldPrefix} has a duplicate id: ${id}`);
    }
    seen.add(id);
    return parse(entry, field, id);
  });
}

function optionalDesktopCssDefinitionsField(
  value: unknown,
  fieldPrefix: string,
): HostExtensionDesktopCssDefinition[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((entry, index) => parseDesktopCssDefinition(entry, index, fieldPrefix));
}

function optionalDesktopViewDefinitionsField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionDesktopViewDefinition[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const views = value.map((entry, index) =>
    parseDesktopViewDefinition(entry, index, fieldPrefix, text),
  );
  const seen = new Set<string>();
  for (const view of views) {
    if (seen.has(view.id)) {
      throw new Error(`Extension field ${fieldPrefix} has a duplicate view id: ${view.id}`);
    }
    seen.add(view.id);
  }
  return views;
}

async function optionalCliContributionSetField(
  value: unknown,
  options: HostExtensionManifestParseOptions,
  fieldPrefix: string,
): Promise<HostExtensionCliContributionSet | undefined> {
  if (!isRecord(value)) {
    return undefined;
  }

  const hooks = await optionalCliUiHookDefinitionsField(
    value.hooks,
    options,
    `${fieldPrefix}.hooks`,
  );
  if (hooks.length === 0) {
    return undefined;
  }

  return { hooks };
}

async function optionalCliUiHookDefinitionsField(
  value: unknown,
  options: HostExtensionManifestParseOptions,
  fieldPrefix: string,
): Promise<HostExtensionCliUiHookDefinition[]> {
  if (value === undefined || value === null) {
    return [];
  }

  if (!isRecord(value)) {
    throw new Error(
      `Extension field ${fieldPrefix} must be an object that references an external resource file via path.`,
    );
  }

  const hooksPath = stringField(value.path, `${fieldPrefix}.path`);
  assertSafeRelativePath(hooksPath, `${fieldPrefix}.path`);
  const readRelativeTextFile = options.readRelativeTextFile;
  if (!readRelativeTextFile) {
    throw new Error(`The current context cannot read extension ${fieldPrefix}.path: ${hooksPath}`);
  }

  const raw = await readRelativeTextFile(hooksPath, `${fieldPrefix}.path`);
  return parseCliUiHookDocument(raw, hooksPath);
}

function parseCliUiHookDocument(
  raw: string,
  resourcePath: string,
): HostExtensionCliUiHookDefinition[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`The extension CLI hooks resource is not valid JSON: ${resourcePath}`);
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.hooks)) {
    throw new Error(
      `The extension CLI hooks resource must be an object of the form { "hooks": [...] }: ${resourcePath}`,
    );
  }

  return parsed.hooks.map((entry, index) =>
    parseCliUiHookDefinition(entry, index, `CLI hooks resource ${resourcePath}.hooks`),
  );
}

function parseCliUiHookDefinition(
  value: unknown,
  index: number,
  fieldPrefix = "contributes.cli.hooks",
): HostExtensionCliUiHookDefinition {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix}[${index}] must be an object.`);
  }

  const slot = enumField(
    value.slot,
    `${fieldPrefix}[${index}].slot`,
    SUPPORTED_HOST_EXTENSION_CLI_UI_SLOTS,
  );
  const variant = optionalEnumField(
    value.variant,
    `${fieldPrefix}[${index}].variant`,
    SUPPORTED_HOST_EXTENSION_CLI_UI_VARIANTS,
  );
  const tokens = optionalCliUiHookTokensField(value.tokens, `${fieldPrefix}[${index}].tokens`);
  const prefix = optionalStringField(value.prefix);
  const suffix = optionalStringField(value.suffix);

  return {
    slot,
    ...(variant ? { variant } : {}),
    ...(tokens ? { tokens } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
}

function optionalCliUiHookTokensField(
  value: unknown,
  fieldPrefix: string,
): HostExtensionCliUiHookTokens | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const foreground = optionalEnumField(
    value.foreground,
    `${fieldPrefix}.foreground`,
    SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES,
  );
  const border = optionalEnumField(
    value.border,
    `${fieldPrefix}.border`,
    SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES,
  );
  const accent = optionalEnumField(
    value.accent,
    `${fieldPrefix}.accent`,
    SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES,
  );

  if (!foreground && !border && !accent) {
    return undefined;
  }

  return {
    ...(foreground ? { foreground } : {}),
    ...(border ? { border } : {}),
    ...(accent ? { accent } : {}),
  };
}

function parseDesktopPages(
  value: unknown,
  fieldPrefix: string,
  kind: "page" | "tab",
  text: ExtensionLocalizedField,
): HostExtensionDesktopPageDefinition[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const field = `${fieldPrefix}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${field} must be an object.`);
    }
    const id = stringField(entry.id, `${field}.id`);
    if (!EXTENSION_FIELD_KEY_PATTERN.test(id)) {
      throw new Error(`Invalid extension ${kind} id: ${id}`);
    }
    if (seen.has(id)) {
      throw new Error(`Extension field ${fieldPrefix} has a duplicate ${kind} id: ${id}`);
    }
    seen.add(id);
    const pagePath = stringField(entry.path, `${field}.path`);
    assertSafeRelativePath(pagePath, `${field}.path`);
    if (!pagePath.toLowerCase().endsWith(".html")) {
      throw new Error(`Extension field ${field}.path must be an HTML page.`);
    }
    const page = {
      id,
      name: text(entry.name, `${field}.name`),
      path: pagePath,
      icon: parseDesktopTabIcon(entry.icon, `${field}.icon`),
    };
    if (kind === "page") {
      return page;
    }
    const authorization = optionalStringField(entry.authorization);
    const defaultScope = optionalEnumField(
      entry.defaultScope,
      `${field}.defaultScope`,
      SUPPORTED_HOST_EXTENSION_DESKTOP_TAB_SCOPES,
    );
    return {
      ...page,
      ...(defaultScope ? { defaultScope } : {}),
      ...(authorization ? { authorization } : {}),
    };
  });
}

function parseDesktopTabIcon(value: unknown, fieldPrefix: string): HostExtensionDesktopTabIcon {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error(`Extension field ${fieldPrefix} must be an icon descriptor.`);
  }
  if (value.type === "spirit") {
    const name = stringField(value.name, `${fieldPrefix}.name`);
    if (!isSpiritIconName(name)) {
      throw new Error(`Unknown Spirit Icon name: ${name}`);
    }
    return { type: "spirit", name };
  }
  if (value.type === "file") {
    if (value.monochrome !== undefined && typeof value.monochrome !== "boolean")
      throw new Error("Icon monochrome must be a boolean.");
    const iconPath = stringField(value.path, `${fieldPrefix}.path`);
    assertSafeRelativePath(iconPath, `${fieldPrefix}.path`);
    if (!/\.(?:svg|png|jpe?g|webp)$/iu.test(iconPath)) {
      throw new Error(
        `Extension field ${fieldPrefix}.path must reference an SVG, PNG, JPEG, or WebP icon.`,
      );
    }
    return {
      type: "file",
      path: iconPath,
      ...(value.monochrome === true ? { monochrome: true } : {}),
    };
  }
  throw new Error(`Extension field ${fieldPrefix}.type must be "spirit" or "file".`);
}

function parseDesktopCssDefinition(
  value: unknown,
  index: number,
  fieldPrefix: string,
): HostExtensionDesktopCssDefinition {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix}[${index}] must be an object.`);
  }

  const cssPath = stringField(value.path, `${fieldPrefix}[${index}].path`);
  assertSafeRelativePath(cssPath, `${fieldPrefix}[${index}].path`);
  const media = optionalStringField(value.media);

  return {
    path: cssPath,
    ...(media ? { media } : {}),
  };
}

function parseDesktopViewDefinition(
  value: unknown,
  index: number,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionDesktopViewDefinition {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix}[${index}] must be an object.`);
  }

  const id = stringField(value.id, `${fieldPrefix}[${index}].id`);
  if (!EXTENSION_FIELD_KEY_PATTERN.test(id)) {
    throw new Error(`Invalid extension view id: ${id}`);
  }

  const viewPath = stringField(value.path, `${fieldPrefix}[${index}].path`);
  assertSafeRelativePath(viewPath, `${fieldPrefix}[${index}].path`);
  if (!viewPath.endsWith(".html")) {
    throw new Error(`Extension field ${fieldPrefix}[${index}].path must be an .html page.`);
  }

  const title =
    value.title === undefined ? undefined : text(value.title, `${fieldPrefix}[${index}].title`);
  const width = optionalPositiveNumberField(value.width, `${fieldPrefix}[${index}].width`);
  const height = optionalPositiveNumberField(value.height, `${fieldPrefix}[${index}].height`);
  const chrome = optionalEnumField(
    value.chrome,
    `${fieldPrefix}[${index}].chrome`,
    SUPPORTED_HOST_EXTENSION_DESKTOP_VIEW_CHROMES,
  );

  return {
    id,
    path: viewPath,
    ...(title ? { title } : {}),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(chrome ? { chrome } : {}),
  };
}

function optionalPositiveNumberField(value: unknown, fieldName: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Extension field ${fieldName} must be a positive number.`);
  }
  return value;
}

function optionalDesktopSettingsPageDefinitionField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionDesktopSettingsPageDefinition | undefined {
  if (value === undefined || value === null || value === false) {
    return undefined;
  }
  if (value === true) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be a boolean or an object.`);
  }

  const title = value.title === undefined ? undefined : text(value.title, `${fieldPrefix}.title`);
  return title ? { title } : {};
}

/**
 * Declaration-vs-content check, owned by the marketplace toolkit (registry CI
 * runs the same code). The host injects the agent-core MCP / hooks config
 * parsers so both sides validate with identical semantics.
 */
async function assertDeclaredInstructionContributionFiles(
  contributes: HostExtensionContributionSet | undefined,
  options: HostExtensionManifestParseOptions,
  secretSlots: readonly string[],
): Promise<void> {
  await assertToolkitDeclaredInstructionContributionFiles(contributes, {
    ...(options.readRelativeTextFile ? { readRelativeTextFile: options.readRelativeTextFile } : {}),
    ...(options.listRelativeChildDirectories
      ? { listRelativeChildDirectories: options.listRelativeChildDirectories }
      : {}),
    validators: { parseMcpConfigFile, parseHooksConfigFile },
    secretSlots,
    fieldPrefix: "manifest.contributes",
  });
}

function optionalSettingsSchemaField(
  value: unknown,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionSettingDefinition[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }

  return value.map((entry, index) => parseSettingDefinition(entry, index, fieldPrefix, text));
}

function parseSettingDefinition(
  value: unknown,
  index: number,
  fieldPrefix: string,
  text: ExtensionLocalizedField,
): HostExtensionSettingDefinition {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldPrefix}[${index}] must be an object.`);
  }

  const key = stringField(value.key, `${fieldPrefix}[${index}].key`);
  if (!EXTENSION_FIELD_KEY_PATTERN.test(key)) {
    throw new Error(`Invalid extension setting key: ${key}`);
  }

  const type = enumField(
    value.type,
    `${fieldPrefix}[${index}].type`,
    SUPPORTED_HOST_EXTENSION_SETTING_TYPES,
  );
  const title = text(value.title, `${fieldPrefix}[${index}].title`);
  const description =
    value.description === undefined
      ? undefined
      : text(value.description, `${fieldPrefix}[${index}].description`);
  const placeholder =
    value.placeholder === undefined
      ? undefined
      : text(value.placeholder, `${fieldPrefix}[${index}].placeholder`);
  const required = optionalBooleanField(value.required);
  const defaultValue = optionalSettingDefaultValueField(
    value.defaultValue,
    `${fieldPrefix}[${index}].defaultValue`,
    type,
  );
  const options = optionalSettingOptionsField(
    value.options,
    type,
    `${fieldPrefix}[${index}].options`,
    text,
  );

  return {
    key,
    type,
    title,
    ...(description ? { description } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(required !== undefined ? { required } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(options.length > 0 ? { options } : {}),
  };
}

function optionalSettingOptionsField(
  value: unknown,
  type: HostExtensionSettingType,
  fieldName: string,
  text: ExtensionLocalizedField,
): HostExtensionSettingOption[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (type !== "select") {
    throw new Error(
      `Only select-type settings may declare options: ${fieldName.replace(/\.options$/u, "")}`,
    );
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldName} must be an array.`);
  }

  return value.map((entry, optionIndex) => {
    if (!isRecord(entry)) {
      throw new Error(`Extension field ${fieldName}[${optionIndex}] must be an object.`);
    }
    const optionValue = stringField(entry.value, `${fieldName}[${optionIndex}].value`);
    const label = text(entry.label, `${fieldName}[${optionIndex}].label`);
    const description =
      entry.description === undefined
        ? undefined
        : text(entry.description, `${fieldName}[${optionIndex}].description`);
    return {
      value: optionValue,
      label,
      ...(description ? { description } : {}),
    };
  });
}

function optionalSettingDefaultValueField(
  value: unknown,
  fieldName: string,
  type: HostExtensionSettingType,
): HostExtensionSettingDefaultValue | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  switch (type) {
    case "string":
    case "select":
      if (typeof value !== "string") {
        throw new Error(`Extension field ${fieldName} must be a string.`);
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") {
        throw new Error(`Extension field ${fieldName} must be a boolean.`);
      }
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Extension field ${fieldName} must be a number.`);
      }
      return value;
  }
}

function optionalSecretSlotsField(value: unknown, fieldPrefix: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Extension field ${fieldPrefix} must be an array.`);
  }

  const slots = value.map((entry, index) => {
    if (typeof entry !== "string") {
      throw new Error(`Extension field ${fieldPrefix}[${index}] must be a string.`);
    }
    const key = entry.trim();
    if (!EXTENSION_SECRET_SLOT_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid extension secret slot key: ${key}`);
    }
    return key;
  });
  if (new Set(slots).size !== slots.length) {
    throw new Error(`Extension field ${fieldPrefix} must not contain duplicate slots.`);
  }
  return slots;
}

function stringField(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Extension field ${fieldName} must not be empty.`);
  }
  return value.trim();
}

function optionalStringField(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalBooleanField(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function schemaField(value: unknown, fieldName: string): HostExtensionJsonSchema {
  if (!isRecord(value)) {
    throw new Error(`Extension field ${fieldName} must be an object.`);
  }
  return value;
}

function enumField<T extends readonly string[]>(
  value: unknown,
  fieldName: string,
  allowedValues: T,
): T[number] {
  if (typeof value !== "string") {
    throw new Error(`Extension field ${fieldName} must be a string.`);
  }
  const normalized = value.trim() as T[number];
  if (!allowedValues.includes(normalized)) {
    throw new Error(`Extension field ${fieldName} has an invalid value: ${value}`);
  }
  return normalized;
}

function optionalEnumField<T extends readonly string[]>(
  value: unknown,
  fieldName: string,
  allowedValues: T,
): T[number] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return enumField(value, fieldName, allowedValues);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
