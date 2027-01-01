#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const agentCoreRoot = join(dirname(scriptPath), "..");
const defaultRepoRoot = resolve(agentCoreRoot, "..", "..");

const FORBIDDEN_SDK_PATTERNS = [
  /^@ai-sdk\//,
  /^ai$/,
  /^@aws-sdk\//,
  /^@aws\/bedrock-token-generator$/,
  /^@huggingface\/inference$/,
  /^google-auth-library$/,
];

// Provider extensions own vendor SDKs. The shared contract can only use SDKs
// as development or peer dependencies for opt-in presets.
const PROVIDER_EXTENSIONS_PREFIX = "extensions/providers/";
const MANIFEST_RUNTIME_ONLY_PACKAGES = new Set(["packages/provider"]);
const SOURCE_EXCLUDED_PATH_PREFIXES = [
  "packages/provider/src/presets/",
  "packages/provider/src/model-knowledge/",
];
// The eval harness builds provider-specific benchmark inputs.
const PROVIDER_BRANCH_EXCLUDED_PACKAGES = new Set(["packages/eval"]);
const SOURCE_SUBDIRS = ["src", "electron", "app"];
const SKIP_SCAN_DIRS = new Set(["node_modules", "dist", "dist-electron", ".next", "target"]);

const LEGACY_VENDOR_TOKENS = [
  "llmVendor",
  "responsesProvider",
  "upstreamProvider",
  "isManagedProviderToolCall",
  "MOONSHOT_FORMULA",
  "formulaUi",
  "providerUi",
  "DIRECT_THINKING_SWITCH_PROVIDERS",
  "cloudflareGatewayId",
  "CUSTOM_PROVIDER_PRESET_ID",
  "NON_RETRYABLE_PROVIDER_ERROR_CODES",
];

function toPosix(filePath) {
  return filePath.replaceAll("\\", "/");
}

function isForbiddenSdkName(name) {
  return FORBIDDEN_SDK_PATTERNS.some((pattern) => pattern.test(name));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseWorkspacePatterns(yamlText) {
  const patterns = [];
  let inPackages = false;
  for (const rawLine of yamlText.split(/\r?\n/u)) {
    const stripped = rawLine.replace(/#.*$/u, "");
    if (!inPackages) {
      if (/^packages\s*:\s*$/u.test(stripped.trimEnd())) {
        inPackages = true;
      }
      continue;
    }
    const trimmedRight = stripped.trimEnd();
    if (!trimmedRight.trim()) {
      continue;
    }
    const match = /^\s*-\s*(.+?)\s*$/u.exec(trimmedRight);
    if (match) {
      const value = match[1].replace(/^["']|["']$/gu, "").trim();
      if (value) {
        patterns.push(value);
      }
      continue;
    }
    if (/^\S/u.test(trimmedRight)) {
      break;
    }
  }
  return patterns;
}

export function discoverWorkspaceHostPackages(repoRoot) {
  const workspacePath = join(repoRoot, "pnpm-workspace.yaml");
  if (!existsSync(workspacePath)) {
    throw new Error(`Missing pnpm-workspace.yaml at ${workspacePath}`);
  }
  const patterns = parseWorkspacePatterns(readFileSync(workspacePath, "utf8"));
  const found = new Set();

  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      continue;
    }
    const normalized = pattern.replace(/\/+$/u, "");
    if (normalized.endsWith("/*")) {
      const parentRel = normalized.slice(0, -2);
      const parentAbs = join(repoRoot, parentRel);
      if (!existsSync(parentAbs)) {
        continue;
      }
      for (const entry of readdirSync(parentAbs, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) {
          continue;
        }
        const relDir = toPosix(join(parentRel, entry.name));
        if (existsSync(join(repoRoot, relDir, "package.json"))) {
          found.add(relDir);
        }
      }
    } else if (existsSync(join(repoRoot, normalized, "package.json"))) {
      found.add(toPosix(normalized));
    }
  }

  return [...found].filter((relDir) => !relDir.startsWith(PROVIDER_EXTENSIONS_PREFIX)).sort();
}

function listBuiltInProviderIds(repoRoot) {
  const builtInProvidersRoot = join(repoRoot, "extensions", "providers");
  if (!existsSync(builtInProvidersRoot)) {
    return [];
  }
  const ids = new Set();
  for (const entry of readdirSync(builtInProvidersRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = join(builtInProvidersRoot, entry.name);
    const declarationPath = join(dir, "spirit-extension.json");
    // Renamed packages can leave untracked build output behind.
    if (!existsSync(declarationPath) && !existsSync(join(dir, "package.json"))) continue;
    const declaration = JSON.parse(readFileSync(declarationPath, "utf8"));
    ids.add(declaration.name);
    for (const provider of declaration.manifest.contributes.providers) {
      ids.add(provider.id);
    }
  }
  return [...ids].sort();
}

function collectSourceFiles(rootDir) {
  if (!existsSync(rootDir)) {
    return [];
  }
  const files = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        stack.push(join(dir, entry.name));
        continue;
      }
      if (
        /\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name) &&
        !/\.test\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name)
      ) {
        files.push(join(dir, entry.name));
      }
    }
  }
  return files;
}

function isForbiddenImportSpecifier(specifier) {
  if (specifier.includes("provider-presets")) {
    return true;
  }
  return (
    specifier === "ai" ||
    specifier.startsWith("ai/") ||
    specifier.startsWith("@ai-sdk/") ||
    specifier.startsWith("@aws-sdk/") ||
    specifier === "@aws/bedrock-token-generator" ||
    specifier === "@huggingface/inference" ||
    specifier === "google-auth-library"
  );
}

export function runVendorRuntimeCheck(repoRoot = defaultRepoRoot) {
  const hits = [];
  const hostPackages = discoverWorkspaceHostPackages(repoRoot);
  if (hostPackages.length === 0) {
    throw new Error(
      `check-no-vendor-runtime: discovered 0 host packages from ${join(repoRoot, "pnpm-workspace.yaml")}; refusing to fail open.`,
    );
  }

  for (const pkgRelDir of hostPackages) {
    const pkgPath = join(repoRoot, pkgRelDir, "package.json");
    if (!existsSync(pkgPath)) {
      continue;
    }
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const sections = MANIFEST_RUNTIME_ONLY_PACKAGES.has(pkgRelDir)
      ? ["dependencies"]
      : ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];
    for (const section of sections) {
      const deps = pkg[section];
      if (!deps || typeof deps !== "object") {
        continue;
      }
      for (const depName of Object.keys(deps)) {
        if (isForbiddenSdkName(depName)) {
          hits.push(
            `${toPosix(relative(repoRoot, pkgPath))} — forbidden provider SDK in ${section}: ${depName}`,
          );
        }
      }
    }
  }

  const providerIds = listBuiltInProviderIds(repoRoot);
  const providerIdAlternation = providerIds.map(escapeRegExp).join("|");

  const IMPORT_SPECIFIER_RE =
    /(?:from\s+|(?:^|\s)import\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

  const PROVIDER_BRANCH_PATTERNS =
    providerIds.length > 0
      ? [
          new RegExp(`\\bcase\\s+["'](?:built-in/)?(?:${providerIdAlternation})["']\\s*:`),
          new RegExp(
            `\\b(?:extensionId|providerId|provider)\\s*(?:===|!==|==|!=)\\s*["'](?:built-in/)?(?:${providerIdAlternation})["']`,
          ),
          new RegExp(
            `["'](?:built-in/)?(?:${providerIdAlternation})["']\\s*(?:===|!==|==|!=)\\s*(?:extensionId|providerId|provider)\\b`,
          ),
          new RegExp(`["']built-in/(?:${providerIdAlternation})["']`),
        ]
      : [];

  let scannedFiles = 0;

  for (const pkgRelDir of hostPackages) {
    const checkProviderBranches = !PROVIDER_BRANCH_EXCLUDED_PACKAGES.has(pkgRelDir);
    for (const subDir of SOURCE_SUBDIRS) {
      const srcDir = join(repoRoot, pkgRelDir, subDir);
      for (const filePath of collectSourceFiles(srcDir)) {
        const rel = toPosix(relative(repoRoot, filePath));
        if (SOURCE_EXCLUDED_PATH_PREFIXES.some((prefix) => rel.startsWith(prefix))) {
          continue;
        }
        scannedFiles += 1;
        const content = readFileSync(filePath, "utf8");
        const legacyTokens = LEGACY_VENDOR_TOKENS.filter((token) => content.includes(token));
        const lines = content.split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index];

          for (const token of legacyTokens) {
            if (line.includes(token)) {
              hits.push(`${rel}:${index + 1} — forbidden legacy vendor token: ${token}`);
            }
          }

          // Both imports and provider identity checks require a quoted string.
          if (!line.includes('"') && !line.includes("'")) continue;

          IMPORT_SPECIFIER_RE.lastIndex = 0;
          let importMatch;
          while ((importMatch = IMPORT_SPECIFIER_RE.exec(line)) !== null) {
            const specifier = importMatch[1];
            if (specifier && isForbiddenImportSpecifier(specifier)) {
              hits.push(`${rel}:${index + 1} — forbidden provider import: ${specifier}`);
            }
          }

          if (checkProviderBranches) {
            for (const pattern of PROVIDER_BRANCH_PATTERNS) {
              const match = pattern.exec(line);
              if (match) {
                hits.push(`${rel}:${index + 1} — forbidden provider identity branch: ${match[0]}`);
              }
            }
          }
        }
      }
    }
  }

  return {
    hits,
    packageCount: hostPackages.length,
    scannedFiles,
    providerIdCount: providerIds.length,
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(scriptPath);
  } catch {
    return resolve(process.argv[1]) === resolve(scriptPath);
  }
}

if (isExecutedDirectly()) {
  const result = runVendorRuntimeCheck(defaultRepoRoot);
  if (result.hits.length > 0) {
    console.error("check-no-vendor-runtime: structural boundary violations found:");
    for (const hit of result.hits) {
      console.error(`  ${hit}`);
    }
    process.exit(1);
  }
  console.log(
    `check-no-vendor-runtime: clean (${result.packageCount} packages, ${result.scannedFiles} source files, ${result.providerIdCount} built-in extension and provider IDs checked).`,
  );
}
