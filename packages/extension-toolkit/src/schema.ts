// The registry declares Spirit capabilities independently of the npm package manifest.

import { isSpiritIconName } from "@spiritagent/icons/names";
import { product } from "@spiritagent/product";
import { assertMarketplaceIconPath } from "./icon.js";
import { assertRegistryRelativePath } from "./paths.js";
import {
  isMarketplaceVersionString,
  isValidSemverRange,
  parseMarketplaceVersion,
} from "./semver.js";
import {
  assertExtensionMessageReferences,
  parseExtensionLocalization,
  parseLocalizableText,
  type ExtensionLocalization,
  type ExtensionMessageCatalog,
  type LocalizableText,
} from "./localization.js";

export const MARKETPLACE_SCHEMA_VERSION = 1;
export const MARKETPLACE_INDEX_FILE_NAME = "marketplace.json";
export const MARKETPLACE_SPIRIT_DIR_NAME = product.workspaceDataFolderName;
/** Installed extension dump file name; lives at `<installDir>/.spirit/extension.json`. */
export const EXTENSION_DUMP_FILE_NAME = "extension.json";

export const MARKETPLACE_EXTENSION_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
export const MARKETPLACE_CONTRIBUTION_POINT_ID_PATTERN =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/u;
export const EXTENSION_API_ID_PATTERN =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/u;
export const MARKETPLACE_CONTRIBUTION_POINT_MODES = ["list", "declarative"] as const;
export type MarketplaceContributionPointMode =
  (typeof MARKETPLACE_CONTRIBUTION_POINT_MODES)[number];

export type MarketplaceContributionPointIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean };

export interface MarketplaceContributionPointDefinition {
  id: string;
  mode: MarketplaceContributionPointMode;
  displayName: LocalizableText;
  description?: LocalizableText;
  icon?: MarketplaceContributionPointIcon;
}

export function isContributionPointId(key: string): boolean {
  return MARKETPLACE_CONTRIBUTION_POINT_ID_PATTERN.test(key);
}

export const EXTENSION_HOST_KINDS = ["cli", "desktop"] as const;
export type ExtensionHostKind = (typeof EXTENSION_HOST_KINDS)[number];
export const MARKETPLACE_HOST_KINDS = EXTENSION_HOST_KINDS;
export type MarketplaceHostKind = ExtensionHostKind;

export type SchemaTextParser<TText = LocalizableText> = (
  value: unknown,
  fieldName: string,
) => TText;

export const MARKETPLACE_CATEGORIES = [
  "development",
  "productivity",
  "research",
  "providers",
] as const;
export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number];

/** Instruction contributions whose declared files must exist in the package. */
export const MARKETPLACE_INSTRUCTION_CONTRIBUTION_KEYS = [
  "mcp",
  "hooks",
  "skills",
  "rules",
] as const;
export type MarketplaceInstructionContributionKey =
  (typeof MARKETPLACE_INSTRUCTION_CONTRIBUTION_KEYS)[number];

export interface MarketplaceOwner {
  name: string;
  email?: string;
  url?: string;
}

export type MarketplaceExtensionAuthor = MarketplaceOwner;

export interface MarketplaceNpmSource {
  source: "npm";
  /** Pinned `name@x.y.z` specifier; integrity comes from the packument. */
  package: string;
}

/** Dual form: registry-root-relative path string (local) or pinned npm object. */
export type MarketplaceExtensionSource = string | MarketplaceNpmSource;

export interface MarketplaceExtensionExportDeclaration {
  version: string;
}

export interface MarketplaceExtensionConsumeObjectDeclaration {
  range: string;
  optional?: boolean;
}

export type MarketplaceExtensionConsumeDeclaration =
  | string
  | MarketplaceExtensionConsumeObjectDeclaration;

export interface NormalizedExtensionConsumeDeclaration {
  range: string;
  optional: boolean;
}

/**
 * Registry-entry manifest (the runtime declaration). Deep per-field parsing
 * of ui (css, settingsPage, pages, views, tabs) / cli / providers / settingsSchema / secretSlots runs at install
 * time in the host; the toolkit validates structure and declaration
 * consistency so registry CI can gate obviously broken entries.
 */
export interface MarketplaceExtensionManifest {
  supportedHosts: MarketplaceHostKind[];
  activationEvents?: string[];
  requestedCapabilities?: string[];
  contributionPoints?: MarketplaceContributionPointDefinition[];
  contributes?: MarketplaceManifestContributes;
  settingsSchema?: unknown[];
  secretSlots?: string[];
  exports?: Record<string, MarketplaceExtensionExportDeclaration>;
  consumes?: Record<string, MarketplaceExtensionConsumeDeclaration>;
}

export interface MarketplaceManifestContributes {
  mcp?: MarketplaceMcpContributionPresentation[];
  hooks?: MarketplaceHookContributionPresentation[];
  skills?: MarketplaceSkillContributionPresentation[];
  rules?: MarketplaceRuleContributionPresentation;
  /** Deeper contribution shapes (ui / cli / providers) validated at install. */
  [key: string]: unknown;
}

export interface MarketplaceMcpContributionPresentation {
  name: string;
  displayName: LocalizableText;
  /** `extension`: served in-process by the extension's `mcpServers` export. */
  transport: "stdio" | "http" | "extension";
  /** Optional provider id; MCP server is only exposed when an instance of that provider is configured. */
  requiresProviderInstance?: string;
}

export interface MarketplaceHookContributionPresentation {
  event: string;
  displayName: LocalizableText;
}

export interface MarketplaceSkillContributionPresentation {
  name: string;
  displayName: LocalizableText;
  summary: LocalizableText;
}

export interface MarketplaceRuleContributionPresentation {
  displayName: LocalizableText;
  summary: LocalizableText;
}

export interface MarketplaceExtensionEntry extends ExtensionLocalization {
  /** Spirit-owned extension id inside this registry (kebab-case). */
  name: string;
  /** Spirit-owned version (strict semver, no pre-release). */
  version: string;
  source: MarketplaceExtensionSource;
  /** Registry-root-relative SVG path. */
  icon?: string;
  displayName: LocalizableText;
  description: LocalizableText;
  author?: MarketplaceExtensionAuthor;
  category?: MarketplaceCategory;
  keywords?: LocalizableText[];
  /** Project URL (npm package.json homepage convention), shown as the Website row. */
  homepage?: string;
  featured?: boolean;
  /** Built-in registry curation: seed this entry on first launch. */
  defaultInstalled?: boolean;
  /** Optional precomputed SHA-256 digest over bundled entry metadata, icon, and files. */
  contentHash?: string;
  manifest: MarketplaceExtensionManifest;
}

export interface MarketplaceIndex {
  schemaVersion: number;
  /** Registry id (kebab-case), unique within a user's configured sources. */
  name: string;
  displayName: string;
  description?: string;
  owner?: MarketplaceOwner;
  extensions: MarketplaceExtensionEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string.`);
  }
  return value.trim();
}

function optionalString(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requiredString(value, fieldName);
}

function optionalBoolean(value: unknown, fieldName: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`${fieldName} must be a boolean.`);
  }
  return value;
}

function optionalStringArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`${fieldName} must be an array of non-empty strings.`);
  }
  return value.map((item) => (item as string).trim());
}

/** Parse the npm-style person string: "Name <email> (https://url)". */
function parseNpmPersonString(value: string, fieldName: string): MarketplaceOwner {
  const trimmed = value.trim();
  const email = /<([^<>]*)>/.exec(trimmed)?.[1]?.trim();
  const url = /\(([^()]*)\)/.exec(trimmed)?.[1]?.trim();
  const name = trimmed
    .replace(/<[^<>]*>/, "")
    .replace(/\([^()]*\)/, "")
    .trim();
  if (!name) {
    throw new Error(`${fieldName} must name the person: ${value}`);
  }
  return {
    name,
    ...(email ? { email } : {}),
    ...(url ? { url } : {}),
  };
}

function parseOwner(value: unknown, fieldName: string): MarketplaceOwner {
  if (typeof value === "string") {
    return parseNpmPersonString(value, fieldName);
  }
  if (!isRecord(value)) {
    throw new Error(
      `${fieldName} must be an object with a name or an npm-style "Name <email> (url)" string.`,
    );
  }
  const name = requiredString(value.name, `${fieldName}.name`);
  const email = optionalString(value.email, `${fieldName}.email`);
  const url = optionalString(value.url, `${fieldName}.url`);
  return {
    name,
    ...(email === undefined ? {} : { email }),
    ...(url === undefined ? {} : { url }),
  };
}

export function assertMarketplaceExtensionName(name: unknown, fieldName: string): string {
  const value = requiredString(name, fieldName);
  if (!MARKETPLACE_EXTENSION_NAME_PATTERN.test(value)) {
    throw new Error(
      `${fieldName} must be kebab-case (lowercase letters, digits, hyphens): ${value}`,
    );
  }
  return value;
}

export function assertExtensionApiId(apiId: unknown, fieldName: string): string {
  if (typeof apiId !== "string" || !EXTENSION_API_ID_PATTERN.test(apiId)) {
    throw new Error(
      `${fieldName} must be a dot-namespaced kebab-case API id (e.g. "automations.engine"): ${String(apiId)}`,
    );
  }
  return apiId;
}

export function parseManifestExports(
  value: unknown,
  fieldName: string,
): Record<string, MarketplaceExtensionExportDeclaration> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }
  const result: Record<string, MarketplaceExtensionExportDeclaration> = {};
  for (const [apiId, spec] of Object.entries(value)) {
    const entryField = `${fieldName}["${apiId}"]`;
    assertExtensionApiId(apiId, entryField);
    if (!isRecord(spec)) {
      throw new Error(`${entryField} must be an object with a version field.`);
    }
    const version = requiredString(spec.version, `${entryField}.version`);
    parseMarketplaceVersion(version, `${entryField}.version`);
    result[apiId] = { version };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function parseManifestConsumes(
  value: unknown,
  fieldName: string,
): Record<string, MarketplaceExtensionConsumeDeclaration> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }
  const result: Record<string, MarketplaceExtensionConsumeDeclaration> = {};
  for (const [apiId, spec] of Object.entries(value)) {
    const entryField = `${fieldName}["${apiId}"]`;
    assertExtensionApiId(apiId, entryField);
    if (typeof spec === "string") {
      const range = requiredString(spec, entryField);
      if (!isValidSemverRange(range)) {
        throw new Error(`${entryField} must be a valid semver range, got: ${spec}`);
      }
      result[apiId] = range;
      continue;
    }
    if (!isRecord(spec)) {
      throw new Error(
        `${entryField} must be a semver range string or an object with a range field.`,
      );
    }
    const range = requiredString(spec.range, `${entryField}.range`);
    if (!isValidSemverRange(range)) {
      throw new Error(
        `${entryField}.range must be a valid semver range, got: ${String(spec.range)}`,
      );
    }
    const optional = optionalBoolean(spec.optional, `${entryField}.optional`);
    result[apiId] = {
      range,
      ...(optional === undefined ? {} : { optional }),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function normalizeManifestConsumes(
  value: unknown,
  fieldName: string,
): Record<string, NormalizedExtensionConsumeDeclaration> | undefined {
  const parsed = parseManifestConsumes(value, fieldName);
  if (!parsed) {
    return undefined;
  }
  const normalized: Record<string, NormalizedExtensionConsumeDeclaration> = {};
  for (const [apiId, spec] of Object.entries(parsed)) {
    normalized[apiId] =
      typeof spec === "string"
        ? { range: spec, optional: false }
        : { range: spec.range, optional: spec.optional ?? false };
  }
  return normalized;
}

export function assertNoSelfConsumption(
  exportsDecl: Readonly<Record<string, unknown>> | undefined,
  consumesDecl: Readonly<Record<string, unknown>> | undefined,
  fieldName: string,
): void {
  if (!exportsDecl || !consumesDecl) {
    return;
  }
  for (const apiId of Object.keys(consumesDecl)) {
    if (Object.prototype.hasOwnProperty.call(exportsDecl, apiId)) {
      throw new Error(
        `${fieldName} cannot both export and consume the same extension API: ${apiId}`,
      );
    }
  }
}

const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;

export interface ParsedNpmPackageSpecifier {
  packageName: string;
  version: string;
}

/** Parse a pinned `name@x.y.z` npm specifier; ranges and tags are rejected. */
export function parseNpmPackageSpecifier(
  value: string,
  fieldName: string,
): ParsedNpmPackageSpecifier {
  const trimmed = value.trim();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    throw new Error(`${fieldName} must be a pinned "name@x.y.z" specifier: ${value}`);
  }
  const packageName = trimmed.slice(0, atIndex);
  const version = trimmed.slice(atIndex + 1);
  if (!NPM_PACKAGE_NAME_PATTERN.test(packageName)) {
    throw new Error(`${fieldName} has an invalid npm package name: ${packageName}`);
  }
  parseMarketplaceVersion(version, `${fieldName} version`);
  return { packageName, version };
}

export type MarketplaceResolvedSource =
  | { kind: "local"; path: string }
  | { kind: "npm"; packageName: string; version: string };

export function resolveMarketplaceExtensionSource(
  source: unknown,
  fieldName: string,
): MarketplaceResolvedSource {
  if (typeof source === "string") {
    return { kind: "local", path: assertRegistryRelativePath(source, fieldName) };
  }
  if (isRecord(source)) {
    if (source.source === "npm") {
      const specifier = requiredString(source.package, `${fieldName}.package`);
      const parsed = parseNpmPackageSpecifier(specifier, `${fieldName}.package`);
      return { kind: "npm", packageName: parsed.packageName, version: parsed.version };
    }
    throw new Error(
      `${fieldName}.source must be "npm" (git and other backends are reserved for future use).`,
    );
  }
  throw new Error(`${fieldName} must be a registry-relative path string or an npm source object.`);
}

function parseManifest(value: unknown, fieldName: string): MarketplaceExtensionManifest {
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }

  const supportedHosts = parseSupportedHosts(value.supportedHosts, `${fieldName}.supportedHosts`);

  const activationEvents = optionalStringArray(
    value.activationEvents,
    `${fieldName}.activationEvents`,
  );
  const requestedCapabilities = optionalStringArray(
    value.requestedCapabilities,
    `${fieldName}.requestedCapabilities`,
  );
  const contributionPoints =
    value.contributionPoints === undefined
      ? undefined
      : parseContributionPointDefinitions(
          value.contributionPoints,
          `${fieldName}.contributionPoints`,
        );

  let contributes: MarketplaceManifestContributes | undefined;
  if (value.contributes !== undefined) {
    if (!isRecord(value.contributes)) {
      throw new Error(`${fieldName}.contributes must be an object.`);
    }
    const customContributes: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value.contributes)) {
      if (!key.includes(".")) {
        continue;
      }
      if (!isContributionPointId(key)) {
        throw new Error(
          `${fieldName}.contributes["${key}"] has an invalid dot-namespaced contribution point id: ${key}`,
        );
      }
      if (entryValue === undefined) {
        continue;
      }
      customContributes[key] = parseCustomContributionValue(
        entryValue,
        `${fieldName}.contributes["${key}"]`,
      );
    }
    contributes = {
      ...value.contributes,
      ...customContributes,
      ...(value.contributes.mcp === undefined
        ? {}
        : {
            mcp: parseMcpContributionPresentations(
              value.contributes.mcp,
              `${fieldName}.contributes.mcp`,
            ),
          }),
      ...(value.contributes.hooks === undefined
        ? {}
        : {
            hooks: parseHookContributionPresentations(
              value.contributes.hooks,
              `${fieldName}.contributes.hooks`,
            ),
          }),
      ...(value.contributes.skills === undefined
        ? {}
        : {
            skills: parseSkillContributionPresentations(
              value.contributes.skills,
              `${fieldName}.contributes.skills`,
            ),
          }),
      ...(value.contributes.rules === undefined
        ? {}
        : {
            rules: parseRuleContributionPresentation(
              value.contributes.rules,
              `${fieldName}.contributes.rules`,
            ),
          }),
    };
  }

  if (value.settingsSchema !== undefined && !Array.isArray(value.settingsSchema)) {
    throw new Error(`${fieldName}.settingsSchema must be an array.`);
  }
  if (
    value.secretSlots !== undefined &&
    (!Array.isArray(value.secretSlots) ||
      value.secretSlots.some((entry) => typeof entry !== "string"))
  ) {
    throw new Error(`${fieldName}.secretSlots must be an array of strings.`);
  }

  const exportsDecl = parseManifestExports(value.exports, `${fieldName}.exports`);
  const consumesDecl = parseManifestConsumes(value.consumes, `${fieldName}.consumes`);
  assertNoSelfConsumption(exportsDecl, consumesDecl, fieldName);

  assertDeclarationConsistency(requestedCapabilities, contributes, activationEvents, fieldName);

  return {
    supportedHosts,
    ...(activationEvents ? { activationEvents } : {}),
    ...(requestedCapabilities ? { requestedCapabilities } : {}),
    ...(contributionPoints && contributionPoints.length > 0 ? { contributionPoints } : {}),
    ...(contributes ? { contributes } : {}),
    ...(value.settingsSchema ? { settingsSchema: value.settingsSchema as unknown[] } : {}),
    ...(value.secretSlots ? { secretSlots: value.secretSlots as string[] } : {}),
    ...(exportsDecl ? { exports: exportsDecl } : {}),
    ...(consumesDecl ? { consumes: consumesDecl } : {}),
  };
}

/** Declared contributions and requested capabilities must agree (both directions). */
function assertDeclarationConsistency(
  requestedCapabilities: readonly string[] | undefined,
  contributes: MarketplaceManifestContributes | undefined,
  activationEvents: readonly string[] | undefined,
  fieldName: string,
): void {
  const capabilities = new Set(requestedCapabilities ?? []);
  for (const key of MARKETPLACE_INSTRUCTION_CONTRIBUTION_KEYS) {
    const hasContribution = contributes?.[key] !== undefined;
    const hasCapability = capabilities.has(key);
    if (hasContribution === hasCapability) {
      continue;
    }
    throw new Error(
      hasContribution
        ? `The entry declares ${fieldName}.contributes.${key} but is missing ${key} in ${fieldName}.requestedCapabilities.`
        : `The entry declares the ${key} capability but is missing ${fieldName}.contributes.${key}.`,
    );
  }
  const hasUiContribution = contributes?.["ui"] !== undefined;
  const hasCliContribution = contributes?.["cli"] !== undefined;
  if (
    contributes?.["modelCapabilities"] !== undefined &&
    (!capabilities.has("models") || !capabilities.has("sessions") || !capabilities.has("mcp"))
  ) {
    throw new Error(
      `${fieldName}.contributes.modelCapabilities requires models, sessions and mcp access.`,
    );
  }
  const hasProviderContribution = contributes?.["providers"] !== undefined;
  if (hasUiContribution !== capabilities.has("ui")) {
    throw new Error(
      hasUiContribution
        ? `The entry declares ${fieldName}.contributes.ui but is missing ui in ${fieldName}.requestedCapabilities.`
        : `The entry declares the ui capability but is missing ${fieldName}.contributes.ui.`,
    );
  }
  if (hasCliContribution !== capabilities.has("cli-ui")) {
    throw new Error(
      hasCliContribution
        ? `The entry declares ${fieldName}.contributes.cli but is missing cli-ui in ${fieldName}.requestedCapabilities.`
        : `The entry declares the cli-ui capability but is missing ${fieldName}.contributes.cli.`,
    );
  }
  if (hasProviderContribution !== capabilities.has("provider")) {
    throw new Error(
      hasProviderContribution
        ? `The entry declares ${fieldName}.contributes.providers but is missing provider in ${fieldName}.requestedCapabilities.`
        : `The entry declares the provider capability but is missing ${fieldName}.contributes.providers.`,
    );
  }
  if (
    (hasProviderContribution || capabilities.has("provider")) &&
    activationEvents?.includes("onStartup")
  ) {
    throw new Error(
      `Provider extensions must not declare "onStartup" in ${fieldName}.activationEvents.`,
    );
  }
}

export function parseSupportedHosts(value: unknown, fieldName: string): ExtensionHostKind[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${fieldName} must be a non-empty array.`);
  }
  const result: ExtensionHostKind[] = [];
  for (const [index, host] of value.entries()) {
    if (typeof host !== "string") {
      throw new Error(`${fieldName}[${index}] must be one of: ${EXTENSION_HOST_KINDS.join(", ")}.`);
    }
    const trimmed = host.trim();
    if (!(EXTENSION_HOST_KINDS as readonly string[]).includes(trimmed)) {
      throw new Error(`${fieldName}[${index}] must be one of: ${EXTENSION_HOST_KINDS.join(", ")}.`);
    }
    const kind = trimmed as ExtensionHostKind;
    if (!result.includes(kind)) {
      result.push(kind);
    }
  }
  return result;
}

export function parseMcpContributionPresentations<TText = LocalizableText>(
  value: unknown,
  fieldName: string,
  parseText: SchemaTextParser<TText> = parseLocalizableText as SchemaTextParser<TText>,
): Array<{
  name: string;
  displayName: TText;
  transport: "stdio" | "http" | "extension";
  requiresProviderInstance?: string;
}> {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  return value.map((entry, index) => {
    const field = `${fieldName}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${field} must be an object.`);
    }
    const transport = requiredString(entry.transport, `${field}.transport`);
    if (transport !== "stdio" && transport !== "http" && transport !== "extension") {
      throw new Error(`${field}.transport must be "stdio", "http", or "extension".`);
    }
    const requiresProviderInstance = optionalString(
      entry.requiresProviderInstance,
      `${field}.requiresProviderInstance`,
    );
    return {
      name: requiredString(entry.name, `${field}.name`),
      displayName: parseText(entry.displayName, `${field}.displayName`),
      transport,
      ...(requiresProviderInstance ? { requiresProviderInstance } : {}),
    };
  });
}

export function parseHookContributionPresentations<TText = LocalizableText>(
  value: unknown,
  fieldName: string,
  parseText: SchemaTextParser<TText> = parseLocalizableText as SchemaTextParser<TText>,
): Array<{ event: string; displayName: TText }> {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  return value.map((entry, index) => {
    const field = `${fieldName}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${field} must be an object.`);
    }
    return {
      event: requiredString(entry.event, `${field}.event`),
      displayName: parseText(entry.displayName, `${field}.displayName`),
    };
  });
}

export function parseSkillContributionPresentations<TText = LocalizableText>(
  value: unknown,
  fieldName: string,
  parseText: SchemaTextParser<TText> = parseLocalizableText as SchemaTextParser<TText>,
): Array<{ name: string; displayName: TText; summary: TText }> {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  return value.map((entry, index) => {
    const field = `${fieldName}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${field} must be an object.`);
    }
    return {
      name: requiredString(entry.name, `${field}.name`),
      displayName: parseText(entry.displayName, `${field}.displayName`),
      summary: parseText(entry.summary, `${field}.summary`),
    };
  });
}

export function parseContributionPointIcon(
  value: unknown,
  fieldName: string,
): MarketplaceContributionPointIcon {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error(`${fieldName} must be an icon descriptor.`);
  }
  if (value.type === "spirit") {
    const name = requiredString(value.name, `${fieldName}.name`);
    if (!isSpiritIconName(name)) {
      throw new Error(`${fieldName}.name is not a known Spirit Icon name: ${name}`);
    }
    return { type: "spirit", name };
  }
  if (value.type === "file") {
    if (value.monochrome !== undefined && typeof value.monochrome !== "boolean") {
      throw new Error(`${fieldName}.monochrome must be a boolean.`);
    }
    const iconPath = assertRegistryRelativePath(value.path, `${fieldName}.path`);
    if (!/\.(?:svg|png|jpe?g|webp)$/iu.test(iconPath)) {
      throw new Error(
        `${fieldName}.path must reference an SVG, PNG, JPEG, or WebP icon: ${iconPath}`,
      );
    }
    return {
      type: "file",
      path: iconPath,
      ...(value.monochrome === true ? { monochrome: true } : {}),
    };
  }
  throw new Error(`${fieldName}.type must be "spirit" or "file".`);
}

export function parseContributionPointDefinitions<TText = LocalizableText>(
  value: unknown,
  fieldName: string,
  parseText: SchemaTextParser<TText> = parseLocalizableText as SchemaTextParser<TText>,
): Array<{
  id: string;
  mode: MarketplaceContributionPointMode;
  displayName: TText;
  description?: TText;
  icon?: MarketplaceContributionPointIcon;
}> {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  const seenIds = new Set<string>();
  return value.map((entry, index) => {
    const field = `${fieldName}[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${field} must be an object.`);
    }
    const id = requiredString(entry.id, `${field}.id`);
    if (!isContributionPointId(id)) {
      throw new Error(
        `${field}.id must be a dot-namespaced lowercase identifier (e.g. "namespace.point"): ${id}`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`${field}.id duplicates an earlier contribution point: ${id}`);
    }
    seenIds.add(id);

    const mode = requiredString(entry.mode, `${field}.mode`);
    if (mode !== "list" && mode !== "declarative") {
      throw new Error(`${field}.mode must be "list" or "declarative".`);
    }
    const displayName = parseText(entry.displayName, `${field}.displayName`);
    const description =
      entry.description === undefined
        ? undefined
        : parseText(entry.description, `${field}.description`);
    const icon =
      entry.icon === undefined
        ? undefined
        : parseContributionPointIcon(entry.icon, `${field}.icon`);
    return {
      id,
      mode,
      displayName,
      ...(description !== undefined ? { description } : {}),
      ...(icon ? { icon } : {}),
    };
  });
}

const FORBIDDEN_CUSTOM_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertNoForbiddenObjectKeys(value: unknown, fieldName: string): void {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertNoForbiddenObjectKeys(entry, `${fieldName}[${index}]`);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CUSTOM_OBJECT_KEYS.has(key)) {
      throw new Error(`${fieldName} must not contain forbidden property "${key}".`);
    }
    assertNoForbiddenObjectKeys(value[key], `${fieldName}.${key}`);
  }
}

function parseCustomContributionRecord(
  entry: Record<string, unknown>,
  fieldName: string,
): Record<string, unknown> {
  assertNoForbiddenObjectKeys(entry, fieldName);
  const result: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(entry)) {
    if (entryValue === undefined) {
      continue;
    }
    let normalized = entryValue;
    if (key === "displayName") {
      normalized = parseLocalizableText(entryValue, `${fieldName}.displayName`);
    } else if (key === "description") {
      normalized = parseLocalizableText(entryValue, `${fieldName}.description`);
    } else if (key === "icon") {
      normalized = parseContributionPointIcon(entryValue, `${fieldName}.icon`);
    }
    Object.defineProperty(result, key, {
      value: normalized,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

function parseCustomContributionValue(
  value: unknown,
  fieldName: string,
): true | Record<string, unknown> | Array<Record<string, unknown>> {
  if (value === true) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const itemField = `${fieldName}[${index}]`;
      if (!isRecord(item)) {
        throw new Error(`${itemField} must be a plain object.`);
      }
      return parseCustomContributionRecord(item, itemField);
    });
  }
  if (isRecord(value)) {
    return parseCustomContributionRecord(value, fieldName);
  }
  throw new Error(`${fieldName} must be true, a plain object, or an array of plain objects.`);
}

export interface ContributionPointFileIconReference {
  field: string;
  path: string;
}

function pushFileIconRef(
  target: ContributionPointFileIconReference[],
  icon: unknown,
  field: string,
): void {
  if (isRecord(icon) && icon.type === "file" && typeof icon.path === "string" && icon.path.trim()) {
    target.push({ field, path: icon.path.trim() });
  }
}

/** Collect every `{ type: "file", path }` icon referenced by `contributionPoints` or custom `contributes`. */
export function collectContributionPointFileIconPaths(
  manifest: Pick<MarketplaceExtensionManifest, "contributionPoints" | "contributes">,
  fieldPrefix = "manifest",
): ContributionPointFileIconReference[] {
  const refs: ContributionPointFileIconReference[] = [];
  for (const [index, point] of (manifest.contributionPoints ?? []).entries()) {
    pushFileIconRef(refs, point.icon, `${fieldPrefix}.contributionPoints[${index}].icon`);
  }
  if (manifest.contributes) {
    for (const [key, value] of Object.entries(manifest.contributes)) {
      if (!isContributionPointId(key)) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const [index, entry] of value.entries()) {
          if (isRecord(entry) && Object.hasOwn(entry, "icon")) {
            pushFileIconRef(
              refs,
              entry.icon,
              `${fieldPrefix}.contributes["${key}"][${index}].icon`,
            );
          }
        }
      } else if (isRecord(value) && Object.hasOwn(value, "icon")) {
        pushFileIconRef(refs, value.icon, `${fieldPrefix}.contributes["${key}"].icon`);
      }
    }
  }
  return refs;
}

export function parseRuleContributionPresentation<TText = LocalizableText>(
  value: unknown,
  fieldName: string,
  parseText: SchemaTextParser<TText> = parseLocalizableText as SchemaTextParser<TText>,
): { displayName: TText; summary: TText } {
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }
  return {
    displayName: parseText(value.displayName, `${fieldName}.displayName`),
    summary: parseText(value.summary, `${fieldName}.summary`),
  };
}

interface MarketplaceExtensionCoreFields extends ExtensionLocalization {
  name: string;
  version: string;
  icon?: string;
  displayName: LocalizableText;
  description: LocalizableText;
  author?: MarketplaceExtensionAuthor;
  category?: MarketplaceCategory;
  keywords?: LocalizableText[];
  homepage?: string;
  manifest: MarketplaceExtensionManifest;
}

function parseCoreFields(
  value: Record<string, unknown>,
  fieldName: string,
): MarketplaceExtensionCoreFields {
  const name = assertMarketplaceExtensionName(value.name, `${fieldName}.name`);
  const version = requiredString(value.version, `${fieldName}.version`);
  if (!isMarketplaceVersionString(version)) {
    parseMarketplaceVersion(version, `${fieldName}.version`);
  }
  const icon =
    value.icon === undefined
      ? undefined
      : assertMarketplaceIconPath(value.icon, `${fieldName}.icon`);
  const localization = parseExtensionLocalization(value, fieldName);
  const displayName = parseLocalizableText(value.displayName, `${fieldName}.displayName`);
  const description = parseLocalizableText(value.description, `${fieldName}.description`);
  const author =
    value.author === undefined ? undefined : parseOwner(value.author, `${fieldName}.author`);
  const category = optionalString(value.category, `${fieldName}.category`);
  if (category && !(MARKETPLACE_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error(`${fieldName}.category must be one of: ${MARKETPLACE_CATEGORIES.join(", ")}.`);
  }
  const keywords = Array.isArray(value.keywords)
    ? value.keywords.map((entry, index) =>
        parseLocalizableText(entry, `${fieldName}.keywords[${index}]`),
      )
    : undefined;
  if (value.keywords !== undefined && !Array.isArray(value.keywords)) {
    throw new Error(`${fieldName}.keywords must be an array of message references.`);
  }
  const homepage = optionalString(value.homepage, `${fieldName}.homepage`);
  const manifest = parseManifest(value.manifest, `${fieldName}.manifest`);
  assertManifestPresentationFields(value.manifest, `${fieldName}.manifest`);
  assertExtensionMessageReferences(
    localization,
    { displayName, description, keywords, manifest },
    fieldName,
  );

  return {
    ...localization,
    name,
    version,
    ...(icon ? { icon } : {}),
    displayName,
    description,
    ...(author ? { author } : {}),
    ...(category ? { category: category as MarketplaceCategory } : {}),
    ...(keywords ? { keywords } : {}),
    ...(homepage ? { homepage } : {}),
    manifest,
  };
}

function assertManifestPresentationFields(value: unknown, fieldName: string): void {
  if (!isRecord(value)) {
    return;
  }
  if (isRecord(value.contributes)) {
    const contributes = value.contributes;
    forEachRecord(
      contributes.authorizations,
      `${fieldName}.contributes.authorizations`,
      (entry, field) => {
        parseLocalizableText(entry.displayName, `${field}.displayName`);
        if (
          entry.scope !== undefined &&
          entry.scope !== "extension" &&
          entry.scope !== "provider-instance"
        ) {
          throw new Error(`${field}.scope must be "extension" or "provider-instance".`);
        }
      },
    );
    if (isRecord(contributes.ui)) {
      const ui = contributes.ui;
      forEachRecord(ui.views, `${fieldName}.contributes.ui.views`, (entry, field) => {
        if (entry.title !== undefined) {
          parseLocalizableText(entry.title, `${field}.title`);
        }
      });
      forEachRecord(ui.pages, `${fieldName}.contributes.ui.pages`, (entry, field) => {
        parseLocalizableText(entry.name, `${field}.name`);
      });
      forEachRecord(ui.tabs, `${fieldName}.contributes.ui.tabs`, (entry, field) => {
        parseLocalizableText(entry.name, `${field}.name`);
        if ("nameKey" in entry) {
          throw new Error(
            `${field}.nameKey is no longer supported; use a message reference in name.`,
          );
        }
      });
      forEachRecord(ui.search, `${fieldName}.contributes.ui.search`, (entry, field) => {
        parseLocalizableText(entry.name, `${field}.name`);
        for (const key of ["description", "placeholder", "emptyMessage"]) {
          if (entry[key] !== undefined) parseLocalizableText(entry[key], `${field}.${key}`);
        }
        forEachRecord(entry.items, `${field}.items`, (item, itemField) => {
          parseLocalizableText(item.title, `${itemField}.title`);
          if (item.description !== undefined) {
            parseLocalizableText(item.description, `${itemField}.description`);
          }
          if (Array.isArray(item.keywords)) {
            item.keywords.forEach((keyword, index) => {
              parseLocalizableText(keyword, `${itemField}.keywords[${index}]`);
            });
          }
          if (isRecord(item.submenu) && item.submenu.placeholder !== undefined) {
            parseLocalizableText(item.submenu.placeholder, `${itemField}.submenu.placeholder`);
          }
        });
      });
      if (isRecord(ui.settingsPage) && ui.settingsPage.title !== undefined) {
        parseLocalizableText(
          ui.settingsPage.title,
          `${fieldName}.contributes.ui.settingsPage.title`,
        );
      }
    }
    forEachRecord(
      contributes.modelCapabilities,
      `${fieldName}.contributes.modelCapabilities`,
      (entry, field) => {
        parseLocalizableText(entry.displayName, `${field}.displayName`);
        parseLocalizableText(entry.description, `${field}.description`);
        if (isRecord(entry.headline)) {
          for (const phase of ["default", "running", "succeeded"]) {
            if (entry.headline[phase] !== undefined)
              parseLocalizableText(entry.headline[phase], `${field}.headline.${phase}`);
          }
        }
      },
    );
    forEachRecord(contributes.providers, `${fieldName}.contributes.providers`, (entry, field) => {
      parseLocalizableText(entry.displayName, `${field}.displayName`);
      if (isRecord(entry.connectForm)) {
        forEachRecord(
          entry.connectForm.fields,
          `${field}.connectForm.fields`,
          (fieldEntry, fieldPath) => {
            parseLocalizableText(fieldEntry.label, `${fieldPath}.label`);
            if (fieldEntry.description !== undefined) {
              parseLocalizableText(fieldEntry.description, `${fieldPath}.description`);
            }
            if (fieldEntry.placeholder !== undefined) {
              parseLocalizableText(fieldEntry.placeholder, `${fieldPath}.placeholder`);
            }
            forEachRecord(fieldEntry.options, `${fieldPath}.options`, (option, optionPath) => {
              parseLocalizableText(option.label, `${optionPath}.label`);
              if (option.description !== undefined) {
                parseLocalizableText(option.description, `${optionPath}.description`);
              }
            });
          },
        );
      }
      if (isRecord(entry.builtinTools)) {
        for (const [toolName, rawTool] of Object.entries(entry.builtinTools)) {
          const toolPath = `${field}.builtinTools.${toolName}`;
          if (!isRecord(rawTool) || !isRecord(rawTool.headline)) {
            continue;
          }
          parseLocalizableText(rawTool.headline.default, `${toolPath}.headline.default`);
          if (rawTool.headline.running !== undefined) {
            parseLocalizableText(rawTool.headline.running, `${toolPath}.headline.running`);
          }
          if (rawTool.headline.succeeded !== undefined) {
            parseLocalizableText(rawTool.headline.succeeded, `${toolPath}.headline.succeeded`);
          }
        }
      }
    });
  }
  if (Array.isArray(value.settingsSchema)) {
    for (const [index, entry] of value.settingsSchema.entries()) {
      const field = `${fieldName}.settingsSchema[${index}]`;
      if (!isRecord(entry)) {
        continue;
      }
      parseLocalizableText(entry.title, `${field}.title`);
      if (entry.description !== undefined) {
        parseLocalizableText(entry.description, `${field}.description`);
      }
      if (entry.placeholder !== undefined) {
        parseLocalizableText(entry.placeholder, `${field}.placeholder`);
      }
      if (Array.isArray(entry.options)) {
        for (const [optionIndex, option] of entry.options.entries()) {
          if (!isRecord(option)) {
            continue;
          }
          const optionField = `${field}.options[${optionIndex}]`;
          parseLocalizableText(option.label, `${optionField}.label`);
          if (option.description !== undefined) {
            parseLocalizableText(option.description, `${optionField}.description`);
          }
        }
      }
    }
  }
}

function forEachRecord(
  value: unknown,
  fieldName: string,
  visit: (entry: Record<string, unknown>, fieldName: string) => void,
): void {
  if (!Array.isArray(value)) {
    return;
  }
  for (const [index, entry] of value.entries()) {
    if (isRecord(entry)) {
      visit(entry, `${fieldName}[${index}]`);
    }
  }
}

function parseEntry(value: unknown, index: number): MarketplaceExtensionEntry {
  const fieldName = `extensions[${index}]`;
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }

  const core = parseCoreFields(value, fieldName);
  const resolvedSource = resolveMarketplaceExtensionSource(value.source, `${fieldName}.source`);
  const source: MarketplaceExtensionSource =
    resolvedSource.kind === "local"
      ? resolvedSource.path
      : { source: "npm", package: `${resolvedSource.packageName}@${resolvedSource.version}` };

  const featured = optionalBoolean(value.featured, `${fieldName}.featured`);
  const defaultInstalled = optionalBoolean(value.defaultInstalled, `${fieldName}.defaultInstalled`);
  const contentHash = optionalString(value.contentHash, `${fieldName}.contentHash`);

  return {
    ...core,
    source,
    ...(featured !== undefined ? { featured } : {}),
    ...(defaultInstalled !== undefined ? { defaultInstalled } : {}),
    ...(contentHash !== undefined ? { contentHash } : {}),
  };
}

/** Parse and validate a marketplace.json document. Throws with a precise field path. */
export function parseMarketplaceIndex(value: unknown): MarketplaceIndex {
  if (!isRecord(value)) {
    throw new Error("marketplace.json must be an object.");
  }
  if (value.schemaVersion !== MARKETPLACE_SCHEMA_VERSION) {
    throw new Error(
      `marketplace.json schemaVersion must be ${MARKETPLACE_SCHEMA_VERSION}, got: ${String(value.schemaVersion)}`,
    );
  }
  const name = assertMarketplaceExtensionName(value.name, "name");
  const displayName = requiredString(value.displayName, "displayName");
  const description = optionalString(value.description, "description");
  const owner = value.owner === undefined ? undefined : parseOwner(value.owner, "owner");

  if (!Array.isArray(value.extensions)) {
    throw new Error("extensions must be an array.");
  }
  const seenNames = new Set<string>();
  const extensions = value.extensions.map((entry, index) => {
    const parsed = parseEntry(entry, index);
    if (seenNames.has(parsed.name)) {
      throw new Error(`extensions[${index}].name duplicates an earlier entry: ${parsed.name}`);
    }
    seenNames.add(parsed.name);
    return parsed;
  });

  return {
    schemaVersion: MARKETPLACE_SCHEMA_VERSION,
    name,
    displayName,
    ...(description ? { description } : {}),
    ...(owner ? { owner } : {}),
    extensions,
  };
}

export function parseMarketplaceIndexText(raw: string): MarketplaceIndex {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("marketplace.json is not valid JSON.");
  }
  return parseMarketplaceIndex(parsed);
}

/**
 * Installed extension dump (`.spirit/extension.json`): the same identity +
 * display + declaration schema as a marketplace entry, plus the owning source
 * id. One manifest schema, three containers (marketplace entry / install dump
 * / ZIP import payload); the dump carries no source backend or curation
 * fields, and its icon path is install-dir-relative.
 */
export interface MarketplaceExtensionDump {
  schemaVersion: number;
  name: string;
  version: string;
  sourceId: string;
  defaultLocale: string;
  messages: Record<string, ExtensionMessageCatalog>;
  displayName: LocalizableText;
  description: LocalizableText;
  icon?: string;
  author?: MarketplaceExtensionAuthor;
  category?: MarketplaceCategory;
  keywords?: LocalizableText[];
  homepage?: string;
  manifest: MarketplaceExtensionManifest;
}

export const EXTENSION_DUMP_SCHEMA_VERSION = 1;

export function parseExtensionDump(value: unknown): MarketplaceExtensionDump {
  if (!isRecord(value)) {
    throw new Error("The extension dump must be an object.");
  }
  if (value.schemaVersion !== EXTENSION_DUMP_SCHEMA_VERSION) {
    throw new Error(
      `The extension dump schemaVersion must be ${EXTENSION_DUMP_SCHEMA_VERSION}, got: ${String(value.schemaVersion)}`,
    );
  }
  const core = parseCoreFields(value, "extension.json");
  const sourceId = requiredString(value.sourceId, "extension.json.sourceId");
  return {
    schemaVersion: EXTENSION_DUMP_SCHEMA_VERSION,
    ...core,
    sourceId,
  };
}

export function parseExtensionDumpText(raw: string): MarketplaceExtensionDump {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("The extension .spirit/extension.json is not valid JSON.");
  }
  return parseExtensionDump(parsed);
}
