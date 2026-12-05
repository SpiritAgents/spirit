---
name: eval
description: Plan, run, diff, and analyze real-harness evaluations on SpiritAgents/spirit via @spiritagent/eval across models, scenarios, or before/after revisions with OS-level sandbox isolation, budget guardrails, and charts. Use when evaluating model-visible changes, tool designs, or architecture trade-offs.
---

# Eval

Run production-grade evaluations against the real Spirit runtime (`@spiritagent/eval` in `packages/eval`) to measure model-visible changes, tool architectures, or multi-model behavior. Never treat evaluations as toy benchmarks, never rely on contextless LLM-as-a-Judge scoring, and never bypass isolation or authorization boundaries.

## 1. Choose the Evaluation Workflow

Always exercise the **real Spirit harness** (`createServerRuntime` via `@spiritagent/eval`) rather than a simplified mock harness:

- **List models and scenarios:** `pnpm run eval -- list`
- **Single-revision matrix:** `pnpm run eval -- --models <ids|all> --scenarios <ids|all> --output-dir <dir>`
  - Automatically builds `@spiritagent/eval` and all workspace dependencies via Turbo before running.
  - Supports catalog IDs, inline effort (`<modelId>@medium`), ad-hoc `<providerId>:<modelName>[@effort]`, `--suite default|targeted|all`, `--runs <n>` for multi-trial stability, `--budget-usd`, and resumable `results.jsonl` (re-running against the same `--output-dir` skips completed cells and retries failed ones).
  - Generates `report.md`, `summary.json`, `score-chart.svg`, and (when `sharp` is available) `score-chart.png`.
- **Lightweight Before / After comparison:** Run `pnpm run eval -- --output-dir <beforeDir>` on the baseline revision and `pnpm run eval -- --output-dir <afterDir>` on the candidate revision, then compare them:
  ```bash
  pnpm run eval:diff -- <beforeDir> <afterDir> --baseline-label before --candidate-label after
  ```
  This computes exact per-cell, per-model, per-scenario, and overall deltas (`diff-report.md`, `diff-summary.json`, `diff-chart.svg` / `diff-chart.png`) and highlights regressions and improvements.
- **Regenerate report from existing `results.jsonl`:** `pnpm run eval:report -- <outputDir>`
- **Extend when needed:** Add new deterministic scenarios as modular files under `packages/eval/src/scenarios/` and register them in `packages/eval/src/scenarios/index.ts` before spending API budget.

All prompts, scenarios, instructions, and fixtures sent to evaluated models must be written in English.

## 2. Plan, Estimate Spend, and Preflight Before Live Calls

Before making any live model API call, present and get explicit user approval for:

- **Matrix:** Exact model IDs (and reasoning effort levels), scenario IDs, trial count (`--runs`), and total cell count.
- **Pricing & Budget:** Per-token pricing for each candidate model, estimated total USD spend, and the `--budget-usd` guardrail.
- **Network & Credentials:** Required outbound API host(s) and how API keys will be supplied.

Validate isolation and wiring with zero API spend first:

```bash
pnpm run eval -- preflight
pnpm run eval -- --dry-run --models openai/gpt-6.2-astra --scenarios high-density-escape-edit
```

## 3. Enforce OS-Level Sandbox Isolation and Credential Safety

- **Kernel-level isolation, not prompt rules:** Isolate evaluated model executions with OS-level sandboxing (`packages/eval/src/sandbox.ts` Seatbelt profiles via `sandbox-exec` on macOS) so evaluated runs cannot reach any network (including `127.0.0.1` / `::1` loopback), read sibling eval artifacts, read the Spirit repository, or inspect sensitive user directories, and can write only inside their isolated run workspace. Built-in file-read permission rules additionally block repository, run-output, config, and sensitive home paths.
- **Keep sandbox and test realism intact:** Confirm preflight checks verify that normal dev tools work inside the workspace while network and cross-run reads are kernel-blocked.
- **Strict credential handling:** Pass API keys through temporary environment variables as directed by the user, and `unset` them immediately after the run completes. Never print, log, write to disk, or commit secret values; if credentials are missing, stop and report the blocker instead of searching for them.

## 4. Analyze Deeply and Preserve Artifacts

Store evaluation outputs, raw cell artifacts, timelines, reports, and charts in an untracked temporary directory (by default `pnpm run eval` writes under `./tmp/`), and never commit them to the repository. Preserve these outputs after completion unless the user asks to remove them, and stop any background processes started for dry runs or mock servers.

Analyze results at production depth rather than quoting aggregate scores alone:

- Inspect final artifacts and deterministic check outcomes, tool-call timelines, round counts, latency/duration, token and cache usage, USD cost, and API reasoning traces/summaries.
- Deliver both structured written analysis (`report.md` / `diff-report.md`) and visual charts (`score-chart.svg`/`png`, `diff-chart.svg`/`png`) with absolute local paths.
- Keep internal evaluation details out of public GitHub Issues unless the user explicitly asks to include them. Include a dedicated Eval summary in a Pull Request body when requested or when validating substantial model-visible changes.
