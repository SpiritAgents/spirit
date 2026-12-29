#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { getLlmFetch } from "@spiritagent/agent-core";
import { runCacheEval, type CacheEvalTarget } from "./cache.js";
import { generateEvalDiff } from "./diff.js";
import { EVAL_MODELS, resolveModelSpec } from "./models.js";
import { generateEvalReportAndCharts } from "./report.js";
import { runEvalMatrix, type EvalRunnerOptions } from "./runner.js";
import { verifySandboxPreflight } from "./sandbox.js";
import { EVAL_SCENARIOS, type EvalSuiteName } from "./scenarios/index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(currentDir, "..", "..", "..");

function stripLeadingSeparator(args: string[]): string[] {
  return args[0] === "--" ? args.slice(1) : args;
}

async function main(): Promise<void> {
  const argv = stripLeadingSeparator(process.argv.slice(2));
  const first = argv[0];

  if (first === "--help" || first === "-h" || first === "help") {
    printHelp();
    return;
  }

  if (first === "cache") {
    await cacheCommand(argv.slice(1));
    return;
  }

  if (first === "list") {
    printCatalog();
    return;
  }

  if (first === "preflight") {
    console.log("[eval] Running macOS sandbox-exec preflight isolation check...");
    const res = await verifySandboxPreflight(defaultRepoRoot);
    console.log(`[eval] Sandbox preflight PASSED: ${res.checks.join(", ")}`);
    return;
  }

  if (first === "report") {
    const reportArgs = stripLeadingSeparator(argv.slice(1));
    const dir = reportArgs[0];
    if (!dir || dir === "--help" || dir === "-h") {
      console.log("Usage: pnpm run eval:report -- <outputDir>");
      return;
    }
    const out = await generateEvalReportAndCharts(dir, { requireFile: true });
    console.log(`[eval] Report regenerated: ${out.reportPath}`);
    console.log(`[eval] Summary JSON: ${out.summaryPath}`);
    console.log(`[eval] Chart SVG: ${out.svgPath}`);
    if (out.pngPath) console.log(`[eval] Chart PNG: ${out.pngPath}`);
    return;
  }

  if (first === "diff") {
    await runDiffCommand(stripLeadingSeparator(argv.slice(1)));
    return;
  }

  const runArgs = first === "run" ? stripLeadingSeparator(argv.slice(1)) : argv;
  const options = parseRunArgs(runArgs);
  if (options.help) {
    printHelp();
    return;
  }

  await runEvalMatrix(options.runner);
}

async function runDiffCommand(argv: string[]): Promise<void> {
  const positional: string[] = [];
  let outputDir: string | undefined;
  let baselineLabel: string | undefined;
  let candidateLabel: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: pnpm run eval:diff -- <baselineDir> <candidateDir> [options]");
      console.log("");
      console.log("Options:");
      console.log(
        "  --output-dir <dir>         Directory to write diff-report.md / diff-chart.svg (defaults to candidateDir)",
      );
      console.log("  --baseline-label <label>   Display label for baseline run");
      console.log("  --candidate-label <label>  Display label for candidate run");
      return;
    }
    if (arg === "--output-dir") outputDir = requireValue(argv, ++i, arg);
    else if (arg === "--baseline-label") baselineLabel = requireValue(argv, ++i, arg);
    else if (arg === "--candidate-label") candidateLabel = requireValue(argv, ++i, arg);
    else if (arg.startsWith("-")) throw new Error(`Unknown diff argument: ${arg}`);
    else positional.push(arg);
  }

  const baselineDir = positional[0];
  const candidateDir = positional[1];
  if (!baselineDir || !candidateDir) {
    throw new Error("Usage: pnpm run eval:diff -- <baselineDir> <candidateDir> [options]");
  }

  const out = await generateEvalDiff({
    baselineDir,
    candidateDir,
    ...(outputDir !== undefined ? { outputDir } : {}),
    ...(baselineLabel !== undefined ? { baselineLabel } : {}),
    ...(candidateLabel !== undefined ? { candidateLabel } : {}),
  });

  const d = out.summary.overall.delta;
  const bMean = out.summary.overall.baseline?.avgScore ?? "N/A";
  const cMean = out.summary.overall.candidate?.avgScore ?? "N/A";
  console.log(
    `[eval:diff] Baseline:  ${out.summary.baselineLabel} (${out.summary.baselineRuns} runs, matched mean=${String(bMean)})`,
  );
  console.log(
    `[eval:diff] Candidate: ${out.summary.candidateLabel} (${out.summary.candidateRuns} runs, matched mean=${String(cMean)})`,
  );
  console.log(
    d
      ? `[eval:diff] Delta: score=${d.avgScoreDelta >= 0 ? "+" : ""}${d.avgScoreDelta}, passRate=${d.passRateDelta >= 0 ? "+" : ""}${d.passRateDelta}%, improved=${out.summary.improvedCount}, regressed=${out.summary.regressedCount}`
      : `[eval:diff] Delta: N/A (0 matched pairs)`,
  );
  console.log(`[eval:diff] Report:    ${out.reportPath}`);
  console.log(`[eval:diff] Summary:   ${out.summaryPath}`);
  console.log(`[eval:diff] Chart SVG: ${out.svgPath}`);
  if (out.pngPath) console.log(`[eval:diff] Chart PNG: ${out.pngPath}`);
}

function parseRunArgs(argv: string[]): { help: boolean; runner: EvalRunnerOptions } {
  const runner: EvalRunnerOptions = {};
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--preflight-only") runner.preflightOnly = true;
    else if (arg === "--dry-run") runner.dryRun = true;
    else if (arg === "--enable-provider-tools") runner.enableProviderTools = true;
    else if (arg === "--keep-scratch") runner.keepScratch = true;
    else if (arg === "--fresh") runner.fresh = true;
    else if (arg === "--site") runner.site = requireValue(argv, ++i, arg);
    else if (arg === "--effort") runner.effort = requireValue(argv, ++i, arg);
    else if (arg === "--output-dir") runner.outputDir = requireValue(argv, ++i, arg);
    else if (arg === "--suite") runner.suite = requireValue(argv, ++i, arg) as EvalSuiteName;
    else if (arg === "--runs") runner.runs = Math.max(1, Number(requireValue(argv, ++i, arg)));
    else if (arg === "--concurrency") {
      runner.concurrency = Math.max(1, Number(requireValue(argv, ++i, arg)));
    } else if (arg === "--budget-usd") {
      runner.budgetUsd = Number(requireValue(argv, ++i, arg));
    } else if (arg === "--timeout-ms") {
      runner.timeoutMs = Number(requireValue(argv, ++i, arg));
    } else if (arg === "--models") {
      runner.models = requireValue(argv, ++i, arg)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--scenarios") {
      runner.scenarios = requireValue(argv, ++i, arg)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help, runner };
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function printCatalog(): void {
  console.log("Models:");
  for (const m of EVAL_MODELS) {
    const tag = m.defaultSelected !== false ? "default" : "targeted";
    const effort = m.effort ? `, effort=${m.effort}` : "";
    console.log(`  - ${m.id} [${tag}, provider=${m.providerId}, env=${m.apiKeyEnv}${effort}]`);
  }
  console.log("");
  console.log(
    "Ad-hoc model syntax: <providerId>:<modelName>[@effort] (e.g. openai:gpt-6.2-astra@medium)",
  );
  console.log("");
  console.log("Scenarios:");
  for (const s of EVAL_SCENARIOS) {
    const tag = s.defaultSelected !== false ? "default" : "targeted";
    console.log(`  - ${s.id} [${tag}, category=${s.category}]`);
  }
}

const cacheUsage =
  "pnpm run eval -- cache --model <provider>:<model>[@effort] [--instance <id>] [--live]";

async function cacheCommand(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      model: { type: "string" },
      instance: { type: "string" },
      live: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(cacheUsage);
    console.log(
      "Runs offline by default. --live uses one managed login and sends four billable requests.",
    );
    return;
  }
  if (!values.model) throw new Error(cacheUsage);
  const spec = resolveModelSpec(values.model);
  if (!/^[a-z0-9-]+$/.test(spec.providerId) || !spec.modelName?.trim()) throw new Error(cacheUsage);
  const adapter = path.join(
    defaultRepoRoot,
    "extensions/providers",
    spec.providerId,
    "scripts/eval-cache.mjs",
  );
  if (!existsSync(adapter)) throw new Error("This provider has no cache eval adapter.");
  let completed = 0;
  try {
    // Provider warnings can contain request details outside the controlled JSON output.
    Object.assign(globalThis, { AI_SDK_LOG_WARNINGS: false });
    const { createCacheEvalTarget } = await import(pathToFileURL(adapter).href);
    const target: CacheEvalTarget = await createCacheEvalTarget({
      instanceId: values.instance ?? spec.providerId,
      effort: spec.effort,
      live: values.live,
      transport: getLlmFetch(),
    });
    for await (const row of runCacheEval(target, spec.modelName, values.live ? 5200 : 0)) {
      process.stdout.write(JSON.stringify({ live: values.live, ...row }) + "\n");
      completed++;
    }
  } catch {
    // SDK errors may contain request headers, bodies or model output.
    console.error(
      `Cache eval stopped after ${completed} completed samples. Check the model, adapter and login.`,
    );
    process.exitCode = 1;
  }
}

function printHelp(): void {
  console.log("Usage:");
  console.log("  pnpm run eval -- [run options]");
  console.log("  " + cacheUsage);
  console.log("  pnpm run eval:diff -- <baselineDir> <candidateDir> [diff options]");
  console.log("  pnpm run eval:report -- <outputDir>");
  console.log("  pnpm run eval -- list | preflight");
  console.log("");
  console.log("Run Options:");
  console.log(
    "  --models <ids|all>       Comma-separated catalog IDs or <provider>:<model>[@effort]",
  );
  console.log("  --scenarios <ids|all>    Comma-separated scenario IDs");
  console.log(
    "  --suite <name>           Scenario suite: default | targeted | all (default: default)",
  );
  console.log("  --effort <level>         Override reasoning effort for all selected models");
  console.log(
    "  --runs <n>               Number of trials per (model, scenario) pair (default: 1)",
  );
  console.log("  --enable-provider-tools  Enable provider search tools on all selected scenarios");
  console.log("  --site <siteId>          Optional provider site override (e.g. cn, intl)");
  console.log(
    "  --output-dir <dir>       Output directory (resumes completed cells if results.jsonl exists)",
  );
  console.log(
    "  --fresh                  Discard existing results.jsonl in --output-dir before running",
  );
  console.log("  --concurrency <n>        Parallel worker count (default: 4)");
  console.log("  --budget-usd <usd>       Cumulative spend guardrail in USD (default: 100)");
  console.log("  --timeout-ms <ms>        Per-cell timeout in ms (default: 240000)");
  console.log("  --keep-scratch           Keep scratch workspaces after successful runs");
  console.log("  --dry-run                Run against an in-process fake OpenAI-compatible server");
  console.log("  --preflight-only         Run macOS sandbox-exec preflight check and exit");
  console.log("");
  printCatalog();
}

void main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
