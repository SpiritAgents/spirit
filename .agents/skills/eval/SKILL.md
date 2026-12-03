---
name: eval
description: Plan, run, and analyze real-harness evaluations on SpiritAgents/spirit across models, scenarios, or runtime modes with OS-level sandbox isolation, budget guardrails, and charts. Use when evaluating model-visible changes, tool designs, or architecture trade-offs.
---

# Eval

Run production-grade evaluations against the real Spirit runtime to measure model-visible changes, tool architectures, or multi-model behavior. Never treat evaluations as toy benchmarks or bypass isolation and authorization boundaries.

## 1. Choose the Evaluation Workflow

Pick the runner that fits the question, and always exercise the **real Spirit harness** rather than a simplified mock harness that distorts runtime or tool behavior:

- **Before / After single-scenario comparison:** Use `pnpm run eval:compare` (`scripts/eval-compare.mjs`) and `pnpm run eval:judge` (`scripts/eval-judge.mjs`) with scenarios from `packages/agent-core/src/eval/scenarios.ts`.
- **Multi-model / multi-scenario matrix:** Use `node scripts/eval/runner.mjs` (`scripts/eval/{runner,sandbox,models,scenarios,worker-run,report-and-chart}.mjs`), which runs each `(model, scenario)` cell in an isolated workspace, records resumable `results.jsonl`, enforces a USD spend guardrail, and generates `report.md`, `summary.json`, `score-chart.svg`, and (when `sharp` is available) `score-chart.png`.
- **Extend when needed:** If existing scenarios, metrics, or runner flags do not capture the architecture or behavior under evaluation, extend `scripts/eval/` or `packages/agent-core/src/eval/` cleanly before spending API budget.

All prompts, scenarios, instructions, and fixtures sent to evaluated models must be written in English.

## 2. Plan, Estimate Spend, and Preflight Before Live Calls

Before making any live model API call, present and get explicit user approval for:

- **Matrix:** Exact model IDs (and reasoning effort levels), scenario IDs, runtime modes/variants, and total cell count.
- **Pricing & Budget:** Per-token pricing for each candidate model, estimated total USD spend, and the `--budget-usd` guardrail.
- **Network & Credentials:** Required outbound API host(s) and how API keys will be supplied.

Validate isolation and wiring with zero API spend first:

```bash
node scripts/eval/runner.mjs --preflight-only
node scripts/eval/runner.mjs --dry-run
```

## 3. Enforce OS-Level Sandbox Isolation and Credential Safety

- **Kernel-level isolation, not prompt rules:** Isolate evaluated model executions with OS-level sandboxing (`scripts/eval/sandbox.mjs` Seatbelt profiles via `sandbox-exec` on macOS) so evaluated runs cannot reach any network (including `127.0.0.1` / `::1` loopback), read sibling eval artifacts, read the Spirit repository, or inspect sensitive user directories, and can write only inside their isolated run workspace. Do not rely on `AGENTS.md` or prompt text to prevent leakage or cheating.
- **Keep sandbox and test realism intact:** Confirm preflight checks verify that normal dev tools work inside the workspace while network and cross-run reads are kernel-blocked.
- **Strict credential handling:** Pass API keys through temporary environment variables as directed by the user, and `unset` them immediately after the run completes. Never print, log, write to disk, or commit secret values; if credentials are missing, stop and report the blocker instead of searching for them.

## 4. Analyze Deeply and Preserve Artifacts

Store evaluation outputs, raw cell artifacts, timelines, reports, and charts in an untracked temporary directory (by default `scripts/eval/runner.mjs` writes under `./tmp/`), and never commit them to the repository. Preserve these outputs after completion unless the user asks to remove them, and stop any background processes started for dry runs or mock servers.

Analyze results at production depth rather than quoting aggregate scores alone:

- Inspect final artifacts and verification outcomes, tool-call timelines, round counts, latency/duration, token and cache usage, USD cost, and API reasoning traces/summaries.
- Deliver both structured written analysis (`report.md` / summary) and visual charts (`score-chart.svg`, and `score-chart.png` when rendered) with absolute local paths.
- Keep internal evaluation details out of public GitHub Issues unless the user explicitly asks to include them. Include a dedicated Eval summary in a Pull Request body when requested or when validating substantial model-visible changes.
