#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import spawn from "cross-spawn";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CHECKS = [
  {
    name: "check-domain-boundaries",
    command: process.execPath,
    args: ["scripts/check-domain-boundaries.mjs"],
    cwd: repoRoot,
  },
  {
    name: "check-test-discovery",
    command: process.execPath,
    args: ["scripts/check-test-discovery.mjs"],
    cwd: repoRoot,
  },
  {
    name: "check-no-vendor-runtime",
    command: process.execPath,
    args: ["scripts/check-no-vendor-runtime.mjs"],
    cwd: path.join(repoRoot, "packages", "agent-core"),
  },
  {
    name: "check-renderer-boundaries",
    command: process.execPath,
    args: ["scripts/check-renderer-boundaries.mjs"],
    cwd: path.join(repoRoot, "apps", "web"),
  },
  {
    name: "check-renderer-agent-core-imports",
    command: process.execPath,
    args: ["scripts/check-renderer-agent-core-imports.mjs"],
    cwd: path.join(repoRoot, "apps", "web"),
  },
  {
    name: "test:scripts",
    command: "pnpm",
    args: ["run", "test:scripts"],
    cwd: repoRoot,
  },
  {
    name: "standalone-package-tests",
    command: "pnpm",
    args: [
      "--filter",
      "@spiritagent/icons",
      "--filter",
      "@spiritagent/product",
      "--filter",
      "@spiritagent/site",
      "run",
      "test",
    ],
    cwd: repoRoot,
  },
];

function runCheck({ name, command, args, cwd }) {
  return new Promise((resolve) => {
    const stdoutChunks = [];
    const stderrChunks = [];
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      resolve({
        name,
        code: 1,
        stdout: "",
        stderr: `${String(error)}\n`,
      });
    });
    child.on("close", (code, signal) => {
      resolve({
        name,
        code: code ?? (signal ? 1 : 0),
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

const results = await Promise.all(CHECKS.map(runCheck));
let failed = 0;

for (const result of results) {
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.code !== 0) {
    failed += 1;
    console.error(`test:checks failed: ${result.name} (exit ${result.code})`);
  }
}

if (failed > 0) {
  process.exitCode = 1;
}
