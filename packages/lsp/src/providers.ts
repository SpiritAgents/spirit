import path from "node:path";

import {
  resolveClangdOnPath,
  resolveCommandOnPath,
  resolveGoplsOnPath,
  resolvePyrightOnPath,
  resolveRustAnalyzerOnPath,
  type ResolvedLanguageServerCommand,
} from "./resolve-server.js";
import { buildJdtlsServerCommand, resolveJdtlsOnPath } from "./resolve-server-jdtls.js";
import { resolveOmnisharpOnPath } from "./resolve-server-omnisharp.js";

export type LspProviderId =
  | "pyright"
  | "gopls"
  | "rust-analyzer"
  | "clangd"
  | "jdtls"
  | "omnisharp";

export type LspProviderResolver = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) => Promise<ResolvedLanguageServerCommand | undefined>;

export interface LspProviderDescriptor {
  id: LspProviderId;
  displayName: string;
  languageLabels: string[];
  extensions: readonly string[];
  languageIds: Readonly<Record<string, string>>;
  resolve: LspProviderResolver;
  /** Optional lightweight resolver used when probing without expensive health checks. */
  resolveLightweight?: LspProviderResolver;
  /** Optional workspace-scoped command builder used when probing for a specific workspace. */
  resolveForWorkspace?: (
    workspaceRoot: string,
  ) => Promise<ResolvedLanguageServerCommand | undefined>;
  /** Optional diagnostic hint logged when probing finds this provider unavailable. */
  unavailableMessage?: string;
}

export type LspProviderDiscoveryStatus = "ready" | "not_found";

export interface LspProviderDiscoveryResult {
  id: LspProviderId;
  status: LspProviderDiscoveryStatus;
  command?: string;
  args?: string[];
}

function defineProvider(
  descriptor: Omit<LspProviderDescriptor, "extensions">,
): LspProviderDescriptor {
  return {
    ...descriptor,
    extensions: Object.keys(descriptor.languageIds),
  };
}

export const LSP_PROVIDERS: readonly LspProviderDescriptor[] = [
  defineProvider({
    id: "pyright",
    displayName: "Pyright",
    languageLabels: ["Python"],
    languageIds: {
      ".py": "python",
      ".pyi": "python",
    },
    resolve: resolvePyrightOnPath,
  }),
  defineProvider({
    id: "gopls",
    displayName: "gopls",
    languageLabels: ["Go"],
    languageIds: {
      ".go": "go",
    },
    resolve: resolveGoplsOnPath,
  }),
  defineProvider({
    id: "rust-analyzer",
    displayName: "rust-analyzer",
    languageLabels: ["Rust"],
    languageIds: {
      ".rs": "rust",
    },
    resolve: resolveRustAnalyzerOnPath,
    resolveLightweight: (env, platform) => resolveCommandOnPath("rust-analyzer", env, platform, []),
    unavailableMessage:
      "[lsp] rust-analyzer is unavailable; run `rustup component add rust-analyzer`",
  }),
  defineProvider({
    id: "clangd",
    displayName: "clangd",
    languageLabels: ["C", "C++"],
    languageIds: {
      ".c": "c",
      ".h": "c",
      ".cpp": "cpp",
      ".cc": "cpp",
      ".cxx": "cpp",
      ".hpp": "cpp",
      ".hh": "cpp",
      ".hxx": "cpp",
    },
    resolve: resolveClangdOnPath,
  }),
  defineProvider({
    id: "jdtls",
    displayName: "Eclipse JDT Language Server",
    languageLabels: ["Java"],
    languageIds: {
      ".java": "java",
    },
    resolve: resolveJdtlsOnPath,
    resolveForWorkspace: buildJdtlsServerCommand,
  }),
  defineProvider({
    id: "omnisharp",
    displayName: "OmniSharp",
    languageLabels: ["C#"],
    languageIds: {
      ".cs": "csharp",
    },
    resolve: resolveOmnisharpOnPath,
  }),
] as const;

const PROVIDER_BY_ID = new Map<LspProviderId, LspProviderDescriptor>(
  LSP_PROVIDERS.map((provider) => [provider.id, provider]),
);

const EXTENSION_TO_PROVIDER = new Map<string, LspProviderId>();
const EXTENSION_TO_LANGUAGE_ID = new Map<string, string>();
for (const provider of LSP_PROVIDERS) {
  for (const [extension, languageId] of Object.entries(provider.languageIds)) {
    const normalized = extension.toLowerCase();
    EXTENSION_TO_PROVIDER.set(normalized, provider.id);
    EXTENSION_TO_LANGUAGE_ID.set(normalized, languageId);
  }
}

function normalizeExtension(extension: string): string {
  const lower = extension.toLowerCase();
  return lower.startsWith(".") ? lower : `.${lower}`;
}

export function routeLspProviderForExtension(extension: string): LspProviderId | undefined {
  if (!extension) {
    return undefined;
  }
  return EXTENSION_TO_PROVIDER.get(normalizeExtension(extension));
}

export function routeLspProviderForPath(resolvedPath: string): LspProviderId | undefined {
  const extension = path.extname(resolvedPath);
  if (!extension) {
    return undefined;
  }
  return routeLspProviderForExtension(extension);
}

export function languageIdForLspExtension(extension: string): string {
  if (!extension) {
    return "plaintext";
  }
  return EXTENSION_TO_LANGUAGE_ID.get(normalizeExtension(extension)) ?? "plaintext";
}

export async function discoverLspProvider(
  id: LspProviderId,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  options: { lightweight?: boolean } = {},
): Promise<LspProviderDiscoveryResult> {
  const provider = PROVIDER_BY_ID.get(id);
  if (!provider) {
    return { id, status: "not_found" };
  }

  const resolver =
    options.lightweight === true && provider.resolveLightweight
      ? provider.resolveLightweight
      : provider.resolve;
  const resolved = await resolver(env, platform);
  if (!resolved) {
    return { id, status: "not_found" };
  }

  return {
    id,
    status: "ready",
    command: resolved.command,
    args: resolved.args,
  };
}

export async function discoverAllLspProviders(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  options: { lightweight?: boolean } = {},
): Promise<LspProviderDiscoveryResult[]> {
  return Promise.all(
    LSP_PROVIDERS.map((provider) => discoverLspProvider(provider.id, env, platform, options)),
  );
}
