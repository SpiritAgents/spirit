#!/usr/bin/env node
/**
 * Structural no-vendor-runtime check:
 * 1. `packages/agent-core/package.json` and every host package under `packages/*` (excluding
 *    `packages/provider`'s optional peer/dev dependencies for opt-in presets) declare zero
 *    provider SDK dependencies.
 * 2. `packages/agent-core/src` and host packages under `packages/*` have zero imports of
 *    provider SDKs or `provider-presets`.
 * 3. `packages/agent-core/src` and host packages have zero `extensionId` / `providerId`
 *    branching switches or legacy vendor runtime tokens; vendor knowledge lives exclusively in
 *    `extensions/providers/*` and `@spiritagent/provider/model-knowledge`.
 *
 * Dependency-free (`node:fs`, `node:path`, `node:url` only); wired into `pnpm test` before vitest.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const agentCoreRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(agentCoreRoot, "..", "..");
const packagesRoot = join(repoRoot, "packages");
const builtInProvidersRoot = join(repoRoot, "extensions", "providers");

const FORBIDDEN_SDK_PATTERNS = [
  /^@ai-sdk\//,
  /^ai$/,
  /^@aws-sdk\//,
  /^@aws\/bedrock-token-generator$/,
  /^@huggingface\/inference$/,
  /^google-auth-library$/,
];

const HOST_PACKAGES_FOR_SOURCE_SCAN = [
  "packages/agent-core",
  "packages/config",
  "packages/provider-host",
  "packages/extensions",
  "packages/sessions",
  "packages/server",
  "packages/workbench",
  "packages/http",
  "packages/acp-server",
  "apps/web",
  "packages/ui",
  "packages/tools",
  "packages/code-completion",
  "packages/workspace",
  "packages/automations",
];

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

function isForbiddenSdkName(name) {
  return FORBIDDEN_SDK_PATTERNS.some((pattern) => pattern.test(name));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function listBuiltInProviderIds() {
  if (!existsSync(builtInProvidersRoot)) {
    return [];
  }
  return readdirSync(builtInProvidersRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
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
        if (entry.name === "node_modules" || entry.name === "dist") {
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

const hits = [];

// 1. Package manifest dependency check across packages/* and apps/web
const manifestTargets = [
  ...readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      pkgPath: join(packagesRoot, entry.name, "package.json"),
    })),
  { name: "web", pkgPath: join(repoRoot, "apps", "web", "package.json") },
];
for (const { name, pkgPath } of manifestTargets) {
  if (!existsSync(pkgPath)) {
    continue;
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const sections =
    name === "provider"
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
          `${relative(repoRoot, pkgPath)} — forbidden provider SDK in ${section}: ${depName}`,
        );
      }
    }
  }
}

// 2 & 3. Source import + provider/extension branching + legacy vendor token checks
const providerIds = listBuiltInProviderIds();
const providerIdAlternation = providerIds.map(escapeRegExp).join("|");

const IMPORT_SPECIFIER_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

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

let scannedFiles = 0;

for (const pkgRelDir of HOST_PACKAGES_FOR_SOURCE_SCAN) {
  const srcDir = join(repoRoot, pkgRelDir, "src");
  for (const filePath of collectSourceFiles(srcDir)) {
    scannedFiles += 1;
    const content = readFileSync(filePath, "utf8");
    const lines = content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const rel = relative(repoRoot, filePath);

      for (const token of LEGACY_VENDOR_TOKENS) {
        if (line.includes(token)) {
          hits.push(`${rel}:${index + 1} — forbidden legacy vendor token: ${token}`);
        }
      }

      IMPORT_SPECIFIER_RE.lastIndex = 0;
      let importMatch;
      while ((importMatch = IMPORT_SPECIFIER_RE.exec(line)) !== null) {
        const specifier = importMatch[1];
        if (specifier && isForbiddenImportSpecifier(specifier)) {
          hits.push(`${rel}:${index + 1} — forbidden provider import: ${specifier}`);
        }
      }

      for (const pattern of PROVIDER_BRANCH_PATTERNS) {
        const match = pattern.exec(line);
        if (match) {
          hits.push(`${rel}:${index + 1} — forbidden provider identity branch: ${match[0]}`);
        }
      }
    }
  }
}

if (hits.length > 0) {
  console.error("check-no-vendor-runtime: structural boundary violations found:");
  for (const hit of hits) {
    console.error(`  ${hit}`);
  }
  process.exit(1);
}

console.log(
  `check-no-vendor-runtime: clean (${HOST_PACKAGES_FOR_SOURCE_SCAN.length} packages, ${scannedFiles} source files, ${providerIds.length} built-in provider ids checked).`,
);
