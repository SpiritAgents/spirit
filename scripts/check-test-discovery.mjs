#!/usr/bin/env node
/**
 * Test discovery gate:
 * Ensures every git-tracked JS/TS test file (`*.test.*` / `*.spec.*`) is collected by
 * either the root Vitest workspace (`vitest list --filesOnly --no-cache`) or an explicit,
 * documented standalone Node test runner entrypoint.
 *
 * Dependency-free (`node:child_process`, `node:fs`, `node:path`, `node:url` only);
 * wired into `pnpm run test:checks`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = path.resolve(path.dirname(scriptPath), "..");

export const JS_TS_TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/**
 * Explicit standalone Node test entrypoints executed outside the Vitest workspace.
 * Each rule corresponds directly to a real runner wired in package scripts or verification tooling.
 */
export const STANDALONE_NODE_TEST_RULES = [
  {
    runner: "@spiritagent/site (`pnpm run test:checks` -> `node --test scripts/*.test.ts`)",
    match: (file) => /^apps\/site\/scripts\/[^/]+\.test\.ts$/u.test(file),
  },
  {
    runner: "@spiritagent/icons (`pnpm run test:checks` -> `node --test scripts/*.test.mjs`)",
    match: (file) => /^packages\/icons\/scripts\/[^/]+\.test\.mjs$/u.test(file),
  },
  {
    runner: "@spiritagent/product (`pnpm run test:checks` -> `node --test test/*.test.mjs`)",
    match: (file) => /^packages\/product\/test\/[^/]+\.test\.mjs$/u.test(file),
  },
  {
    runner: "root script tests (`pnpm run test:scripts`, wired into `pnpm run test:checks`)",
    match: (file) =>
      /^scripts\/[^/]+\.test\.mjs$/u.test(file) ||
      /^scripts\/ci\/[^/]+\.test\.mjs$/u.test(file) ||
      file === "scripts/release/bundle-cli.test.mjs" ||
      file === "scripts/release/deploy-package.test.mjs" ||
      file === "scripts/release/version.test.mjs",
  },
  {
    runner: "product verification suite (`pnpm run product:verify` -> `scripts/product/verify.mjs`)",
    match: (file) =>
      file === "scripts/product/acceptance.test.mjs" ||
      file === "scripts/product/generate-content.test.mjs" ||
      file === "scripts/product/source-audit.test.mjs" ||
      file === "scripts/product/workbench-boundaries.test.mjs" ||
      file === "scripts/release/macos-keychain-sharing.test.mjs" ||
      file === "scripts/release/product-release.test.mjs",
  },
];

function toPosix(filePath) {
  return filePath.replaceAll("\\", "/");
}

export function isJsTsTestFile(filePath) {
  return JS_TS_TEST_FILE_RE.test(filePath);
}

/**
 * Parse stdout from `vitest list --filesOnly --no-cache` into a Set of repo-relative POSIX paths.
 */
export function parseVitestListOutput(stdout, repoRoot = defaultRepoRoot) {
  const files = new Set();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const withoutProject = trimmed.replace(/^\[[^\]]+\]\s+/u, "");
    const normalized = path.isAbsolute(withoutProject)
      ? toPosix(path.relative(repoRoot, withoutProject))
      : toPosix(withoutProject);
    if (normalized) {
      files.add(normalized);
    }
  }
  return files;
}

/**
 * Compare git-tracked test files against Vitest-collected files and standalone Node test rules.
 */
export function checkTestDiscovery({
  trackedFiles,
  vitestFiles,
  standaloneRules = STANDALONE_NODE_TEST_RULES,
}) {
  const trackedTestFiles = trackedFiles.map(toPosix).filter(isJsTsTestFile).sort();
  const orphaned = [];
  let vitestCount = 0;
  let standaloneCount = 0;

  for (const file of trackedTestFiles) {
    if (vitestFiles.has(file)) {
      vitestCount += 1;
      continue;
    }
    if (standaloneRules.some((rule) => rule.match(file))) {
      standaloneCount += 1;
      continue;
    }
    orphaned.push(file);
  }

  return {
    trackedTestCount: trackedTestFiles.length,
    vitestCount,
    standaloneCount,
    orphaned,
  };
}

function listTrackedFiles(repoRoot) {
  const stdout = execFileSync("git", ["ls-files", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout.split("\0").filter(Boolean);
}

function listVitestFiles(repoRoot) {
  const vitestEntry = path.join(repoRoot, "node_modules", "vitest", "vitest.mjs");
  if (!existsSync(vitestEntry)) {
    throw new Error(`Missing Vitest entrypoint at ${vitestEntry}; run pnpm install first.`);
  }
  const result = spawnSync(
    process.execPath,
    [vitestEntry, "list", "--filesOnly", "--no-cache"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `vitest list failed with exit code ${result.status}:\n${result.stderr || result.stdout}`,
    );
  }
  const files = parseVitestListOutput(result.stdout, repoRoot);
  if (files.size === 0) {
    throw new Error("vitest list returned 0 test files; refusing to pass an empty discovery set.");
  }
  return files;
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(scriptPath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(scriptPath);
  }
}

if (isExecutedDirectly()) {
  const trackedFiles = listTrackedFiles(defaultRepoRoot);
  const vitestFiles = listVitestFiles(defaultRepoRoot);
  const report = checkTestDiscovery({ trackedFiles, vitestFiles });

  if (report.orphaned.length > 0) {
    console.error(
      `check-test-discovery: ${report.orphaned.length} tracked test file(s) are not collected by Vitest or any standalone Node test runner:`,
    );
    for (const file of report.orphaned) {
      console.error(`  ${file}`);
    }
    process.exit(1);
  }

  console.log(
    `check-test-discovery: clean (${report.trackedTestCount} tracked test files: ${report.vitestCount} Vitest, ${report.standaloneCount} standalone Node).`,
  );
}
