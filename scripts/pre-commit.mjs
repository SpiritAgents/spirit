#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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

function quoteWindowsCmdArg(arg) {
  // Wrap in double quotes and escape embedded quotes and `%` so `cmd.exe /d /s /c`
  // treats file paths containing spaces or metacharacters (&, ^, (, ), %) literally.
  const escaped = arg.replace(/"/gu, '""').replace(/%/gu, "%%");
  return `"${escaped}"`;
}

function resolvePackageBinJs(name) {
  const pkgDir = path.join(repoRoot, "node_modules", name);
  const pkgJsonPath = path.join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    return null;
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    const relBin =
      typeof pkg.bin === "string"
        ? pkg.bin
        : pkg.bin && typeof pkg.bin === "object"
          ? pkg.bin[name]
          : undefined;
    if (typeof relBin === "string" && relBin.length > 0) {
      const candidate = path.resolve(pkgDir, relBin);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Fall through to standard bin lookup.
  }
  const directBin = path.join(pkgDir, "bin", name);
  return existsSync(directBin) ? directBin : null;
}

/**
 * Resolves a workspace CLI directly from `./node_modules` to avoid `pnpm exec`
 * wrapper startup overhead. On Windows, prefer invoking the package's JS entry
 * via `process.execPath` (`shell: false`); if only a `.cmd` wrapper is present,
 * run it via `cmd.exe /d /s /c` with explicit verbatim quoting instead of `shell: true`.
 */
function resolveLocalBin(name) {
  if (process.platform === "win32") {
    const jsEntry = resolvePackageBinJs(name);
    if (jsEntry) {
      return { command: process.execPath, argsPrefix: [jsEntry], useCmdWrapper: false };
    }
    const cmdBin = path.join(repoRoot, "node_modules", ".bin", `${name}.cmd`);
    if (existsSync(cmdBin)) {
      return { command: cmdBin, argsPrefix: [], useCmdWrapper: true };
    }
    return { command: "pnpm.cmd", argsPrefix: ["exec", name], useCmdWrapper: true };
  }

  const binPath = path.join(repoRoot, "node_modules", ".bin", name);
  if (existsSync(binPath)) {
    return { command: binPath, argsPrefix: [], useCmdWrapper: false };
  }
  return { command: "pnpm", argsPrefix: ["exec", name], useCmdWrapper: false };
}

/**
 * Runs a single check asynchronously while buffering stdout/stderr so concurrent
 * checks never interleave output lines.
 *
 * When `toleratedMessage` is provided, exiting non-zero with that message (e.g.
 * every staged input ignored by linter/formatter patterns) is treated as a pass.
 */
function runCheck({
  command,
  args,
  useCmdWrapper = false,
  displayCommand = command,
  toleratedMessage,
}) {
  return new Promise((resolve) => {
    const spawnCommand = useCmdWrapper ? process.env.ComSpec || "cmd.exe" : command;
    const spawnArgs = useCmdWrapper
      ? ["/d", "/s", "/c", `"${[command, ...args].map(quoteWindowsCmdArg).join(" ")}"`]
      : args;
    const child = spawn(spawnCommand, spawnArgs, {
      cwd: repoRoot,
      shell: false,
      windowsVerbatimArguments: useCmdWrapper,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));

    let settled = false;
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        code: 1,
        stdout: "",
        stderr: `pre-commit: ${displayCommand} is required (${error.message})\n`,
      });
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (signal !== null) {
        resolve({
          ok: false,
          code: 1,
          stdout,
          stderr: `${stderr}pre-commit: ${displayCommand} terminated by signal ${signal}\n`,
        });
        return;
      }
      const exitCode = code ?? 1;
      if (exitCode === 0) {
        resolve({ ok: true, code: 0, stdout, stderr });
        return;
      }
      if (toleratedMessage && `${stdout}${stderr}`.includes(toleratedMessage)) {
        resolve({ ok: true, code: 0, stdout: "", stderr: "" });
        return;
      }
      resolve({ ok: false, code: exitCode, stdout, stderr });
    });
  });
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

const tasks = [];

if (lintTs.length > 0) {
  const oxlint = resolveLocalBin("oxlint");
  tasks.push(
    runCheck({
      command: oxlint.command,
      args: [...oxlint.argsPrefix, "--deny-warnings", ...lintTs],
      useCmdWrapper: oxlint.useCmdWrapper,
      displayCommand: "oxlint",
      toleratedMessage: "No files found to lint",
    }),
  );
}

if (formattable.length > 0) {
  const oxfmt = resolveLocalBin("oxfmt");
  tasks.push(
    runCheck({
      command: oxfmt.command,
      args: [...oxfmt.argsPrefix, "--check", ...formattable],
      useCmdWrapper: oxfmt.useCmdWrapper,
      displayCommand: "oxfmt",
      toleratedMessage: "Expected at least one target file",
    }),
  );
}

if (rustFiles.length > 0) {
  tasks.push(
    runCheck({
      command: "cargo",
      args: ["fmt", "-p", "spirit", "--check", "--", ...rustFiles],
      displayCommand: "cargo",
    }),
  );
}

if (iosXcstringsFiles.length > 0) {
  tasks.push(
    runCheck({
      command: process.execPath,
      args: [path.join(repoRoot, "scripts/check-ios-cjk-spacing.mjs"), "--staged"],
      displayCommand: "check-ios-cjk-spacing",
    }),
  );
}

tasks.push(
  runCheck({
    command: "python3",
    args: [path.join(repoRoot, "scripts/check-invisible-unicode.py"), "--staged"],
    displayCommand: "python3",
  }),
);

const results = await Promise.all(tasks);
let failureCode = 0;
for (const result of results) {
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (!result.ok && failureCode === 0) {
    failureCode = result.code || 1;
  }
}

if (failureCode !== 0) {
  process.exit(failureCode);
}
