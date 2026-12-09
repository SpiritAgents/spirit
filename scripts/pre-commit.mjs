#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const DOC_EXTENSIONS = new Set([".md"]);
const OXFMT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".css",
  ".md",
]);
const LINT_ROOTS = ["packages/", "extensions/", "apps/desktop/", "apps/site/", "apps/web/"];

function posixPath(relpath) {
  return relpath.split(path.sep).join("/");
}

function extensionOf(relpath) {
  const base = relpath.split("/").pop() ?? relpath;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return "";
  }
  return base.slice(dot).toLowerCase();
}

function stagedFiles() {
  const result = spawnSync(
    "git",
    ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
    { cwd: repoRoot, encoding: "buffer" },
  );
  if (result.error) {
    console.error(`pre-commit: git is required (${result.error.message})`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  return result.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map(posixPath);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`pre-commit: ${command} is required (${result.error.message})`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

/** Linters/formatters exit 1 when every staged input is ignore-pattered out; that case is a pass. */
function runTolerantEmpty(command, args, toleratedMessage) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: "pipe",
  });
  if (result.error) {
    console.error(`pre-commit: ${command} is required (${result.error.message})`);
    process.exit(1);
  }
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0 && !output.includes(toleratedMessage)) {
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    process.exit(result.status ?? 1);
  }
  if (result.status === 0) {
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
  }
}

function isLintTs(relpath) {
  return (
    TS_EXTENSIONS.has(extensionOf(relpath)) &&
    LINT_ROOTS.some((root) => relpath === root.slice(0, -1) || relpath.startsWith(root))
  );
}

function isDoc(relpath) {
  return DOC_EXTENSIONS.has(extensionOf(relpath));
}

function isFormattable(relpath) {
  return OXFMT_EXTENSIONS.has(extensionOf(relpath));
}

function isCliRust(relpath) {
  return relpath.startsWith("apps/cli/") && relpath.endsWith(".rs");
}

function isIosXcstrings(relpath) {
  return relpath.startsWith("apps/ios/") && relpath.endsWith(".xcstrings");
}

const files = stagedFiles();
if (files.length === 0) {
  process.exit(0);
}

const lintTs = files.filter(isLintTs);
const shouldFormat = files.some((file) => TS_EXTENSIONS.has(extensionOf(file)) || isDoc(file));
const formattable = shouldFormat ? files.filter(isFormattable) : [];
const rustFiles = files.filter(isCliRust);
const iosXcstringsFiles = files.filter(isIosXcstrings);

if (lintTs.length > 0) {
  runTolerantEmpty("pnpm", ["exec", "oxlint", "--deny-warnings", ...lintTs], "No files found to lint");
}

if (formattable.length > 0) {
  runTolerantEmpty("pnpm", ["exec", "oxfmt", "--check", ...formattable], "Expected at least one target file");
}

if (rustFiles.length > 0) {
  run("cargo", ["fmt", "-p", "spirit", "--check", "--", ...rustFiles]);
}

if (iosXcstringsFiles.length > 0) {
  run("node", [path.join(repoRoot, "scripts/check-ios-cjk-spacing.mjs"), "--staged"]);
}

run("python3", [path.join(repoRoot, "scripts/check-invisible-unicode.py"), "--staged"]);
