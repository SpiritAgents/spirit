#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import spawn from "cross-spawn";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const CHECKS = [
  {
    label: "Run boundary checks and non-Vitest package tests",
    command: "pnpm",
    args: ["run", "test:checks"],
  },
  {
    label: "Lint TypeScript (Oxlint)",
    command: "pnpm",
    args: [
      "exec",
      "oxlint",
      "--deny-warnings",
      "packages",
      "extensions",
      "apps/desktop",
      "apps/site",
      "apps/web",
    ],
  },
  {
    label: "Check TypeScript formatting (Oxfmt)",
    command: "pnpm",
    args: [
      "exec",
      "oxfmt",
      "--check",
      "packages",
      "extensions",
      "apps/desktop",
      "apps/site",
      "apps/web",
    ],
  },
];

function runCheck({ label, command, args }) {
  return new Promise((resolve) => {
    const stdoutChunks = [];
    const stderrChunks = [];
    const startMs = Date.now();
    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      resolve({
        label,
        code: 1,
        durationMs: Date.now() - startMs,
        stdout: "",
        stderr: `${String(error)}\n`,
      });
    });
    child.on("close", (code, signal) => {
      resolve({
        label,
        code: code ?? (signal ? 1 : 0),
        durationMs: Date.now() - startMs,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

const results = await Promise.all(CHECKS.map(runCheck));
let failed = 0;

for (const result of results) {
  const status = result.code === 0 ? "PASS" : `FAIL (exit ${result.code})`;
  console.log(`::group::${result.label} — ${status} (${(result.durationMs / 1000).toFixed(1)}s)`);
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  console.log("::endgroup::");
  if (result.code !== 0) {
    failed += 1;
    console.error(`::error::${result.label} failed with exit code ${result.code}`);
  }
}

if (failed > 0) {
  process.exitCode = 1;
}
