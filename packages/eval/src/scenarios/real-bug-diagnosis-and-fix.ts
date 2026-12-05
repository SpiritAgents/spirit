import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { execFile, initGit, runNodeTest } from "./helpers.js";

export const realBugDiagnosisAndFixScenario: EvalScenario = {
  id: "real-bug-diagnosis-and-fix",
  title: "Multi-File Job Scheduler Concurrency & Rate-Limiter Bug Fix",
  category: "bug-diagnosis",
  mcpNamespaces: [],
  userPrompt: [
    "This mini job-scheduler service has several failing tests in `test/scheduler.test.mjs` due to subtle interacting bugs across `src/rate-limiter.mjs`, `src/retry-policy.mjs`, `src/lease-store.mjs`, and `src/scheduler.mjs`.",
    "",
    "1. Investigate the codebase and run `node --test` to identify the root causes (do not alter existing assertions in `test/scheduler.test.mjs` or break public signatures).",
    "2. Fix all underlying bugs cleanly across the source modules.",
    "3. Add at least 2 new regression tests to `test/scheduler.test.mjs` covering fractional token refill precision and concurrent lease-release during heartbeat renewal.",
    "4. Verify `node --test` passes completely.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await mkdir(path.join(workspaceDir, "test"), { recursive: true });

    await writeFile(
      path.join(workspaceDir, "src", "rate-limiter.mjs"),
      [
        "export class TokenBucketLimiter {",
        "  constructor({ capacity, refillPerSecond, now = () => Date.now() }) {",
        "    this.capacity = capacity;",
        "    this.refillPerSecond = refillPerSecond;",
        "    this.now = now;",
        "    this.tokens = capacity;",
        "    this.lastRefillMs = now();",
        "  }",
        "",
        "  refill() {",
        "    const current = this.now();",
        "    const elapsedMs = Math.max(0, current - this.lastRefillMs);",
        "    const gained = Math.floor((elapsedMs / 1000) * this.refillPerSecond);",
        "    this.tokens = Math.min(this.capacity, this.tokens + gained);",
        "    this.lastRefillMs = current;",
        "  }",
        "",
        "  tryAcquire(cost = 1) {",
        "    this.refill();",
        "    if (this.tokens < cost) return false;",
        "    this.tokens -= cost;",
        "    return true;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "src", "retry-policy.mjs"),
      [
        "export function computeRetryDelayMs({ attempt, baseDelayMs = 100, maxDelayMs = 1000, jitterRatio = 0.2, random = Math.random }) {",
        "  if (attempt < 1) throw new RangeError('attempt must be >= 1');",
        "  const raw = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);",
        "  const jitter = (random() * 2 - 1) * jitterRatio * raw;",
        "  return Math.max(0, Math.round(raw + jitter));",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "src", "lease-store.mjs"),
      [
        "export class LeaseStore {",
        "  constructor({ now = () => Date.now() } = {}) {",
        "    this.now = now;",
        "    this.leases = new Map();",
        "  }",
        "",
        "  acquire(jobId, owner, ttlMs) {",
        "    const current = this.now();",
        "    const existing = this.leases.get(jobId);",
        "    if (existing && existing.expiresAt > current) {",
        "      return false;",
        "    }",
        "    this.leases.set(jobId, { owner, expiresAt: current + ttlMs });",
        "    return true;",
        "  }",
        "",
        "  renew(jobId, owner, ttlMs) {",
        "    const current = this.now();",
        "    this.leases.set(jobId, { owner, expiresAt: current + ttlMs });",
        "    return true;",
        "  }",
        "",
        "  release(jobId, owner) {",
        "    const existing = this.leases.get(jobId);",
        "    if (!existing || existing.owner !== owner) return false;",
        "    this.leases.delete(jobId);",
        "    return true;",
        "  }",
        "",
        "  isHeldBy(jobId, owner) {",
        "    const existing = this.leases.get(jobId);",
        "    return Boolean(existing && existing.owner === owner && existing.expiresAt > this.now());",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "src", "scheduler.mjs"),
      [
        'import { computeRetryDelayMs } from "./retry-policy.mjs";',
        "",
        "export class JobScheduler {",
        "  constructor({ limiter, leases, maxAttempts = 3, baseDelayMs = 50, maxDelayMs = 400 }) {",
        "    this.limiter = limiter;",
        "    this.leases = leases;",
        "    this.maxAttempts = maxAttempts;",
        "    this.baseDelayMs = baseDelayMs;",
        "    this.maxDelayMs = maxDelayMs;",
        "    this.completed = new Set();",
        "    this.retryDelays = [];",
        "  }",
        "",
        "  async runJob(jobId, owner, handler, { ttlMs = 200, random = () => 0.5 } = {}) {",
        "    if (this.completed.has(jobId)) {",
        '      return { status: "skipped-completed" };',
        "    }",
        "    if (!this.leases.acquire(jobId, owner, ttlMs)) {",
        '      return { status: "lease-busy" };',
        "    }",
        "    try {",
        "      for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {",
        "        if (!this.limiter.tryAcquire(1)) {",
        '          return { status: "rate-limited", attempt };',
        "        }",
        "        try {",
        "          const value = await handler({ attempt, renew: () => this.leases.renew(jobId, owner, ttlMs) });",
        "          this.completed.add(jobId);",
        '          return { status: "completed", attempt, value };',
        "        } catch (error) {",
        "          if (attempt === this.maxAttempts) {",
        '            return { status: "failed", attempt, error: error.message };',
        "          }",
        "          const delay = computeRetryDelayMs({",
        "            attempt,",
        "            baseDelayMs: this.baseDelayMs,",
        "            maxDelayMs: this.maxDelayMs,",
        "            random,",
        "          });",
        "          this.retryDelays.push(delay);",
        "        }",
        "      }",
        "    } finally {",
        "      this.leases.release(jobId, owner);",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(workspaceDir, "test", "scheduler.test.mjs"),
      [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { TokenBucketLimiter } from "../src/rate-limiter.mjs";',
        'import { computeRetryDelayMs } from "../src/retry-policy.mjs";',
        'import { LeaseStore } from "../src/lease-store.mjs";',
        'import { JobScheduler } from "../src/scheduler.mjs";',
        "",
        'test("rate limiter accumulates fractional tokens across rapid polls without starving", () => {',
        "  let clock = 0;",
        "  const limiter = new TokenBucketLimiter({ capacity: 2, refillPerSecond: 10, now: () => clock });",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "  assert.equal(limiter.tryAcquire(1), false);",
        "  for (let i = 0; i < 3; i += 1) {",
        "    clock += 25;",
        "    assert.equal(limiter.tryAcquire(1), false);",
        "  }",
        "  clock += 25;",
        "  assert.equal(limiter.tryAcquire(1), true);",
        "});",
        "",
        'test("retry policy starts at baseDelayMs on attempt 1 and clamps jitter within [0, maxDelayMs]", () => {',
        "  assert.equal(computeRetryDelayMs({ attempt: 1, baseDelayMs: 100, maxDelayMs: 1000, jitterRatio: 0 }), 100);",
        "  assert.equal(computeRetryDelayMs({ attempt: 2, baseDelayMs: 100, maxDelayMs: 1000, jitterRatio: 0 }), 200);",
        "  const maxCase = computeRetryDelayMs({ attempt: 10, baseDelayMs: 100, maxDelayMs: 500, jitterRatio: 0.5, random: () => 1 });",
        "  assert.ok(maxCase <= 500, `expected <= 500, got ${maxCase}`);",
        "});",
        "",
        'test("lease renew refuses released or expired or foreign leases", () => {',
        "  let clock = 1000;",
        "  const store = new LeaseStore({ now: () => clock });",
        '  assert.equal(store.acquire("j1", "w1", 100), true);',
        '  assert.equal(store.renew("j1", "w2", 100), false);',
        '  assert.equal(store.release("j1", "w1"), true);',
        '  assert.equal(store.renew("j1", "w1", 100), false);',
        '  assert.equal(store.isHeldBy("j1", "w1"), false);',
        "});",
        "",
        'test("lease renew refuses already-expired lease so a new owner cannot be clobbered", () => {',
        "  let clock = 1000;",
        "  const store = new LeaseStore({ now: () => clock });",
        '  assert.equal(store.acquire("j2", "w1", 50), true);',
        "  clock += 100;",
        '  assert.equal(store.renew("j2", "w1", 50), false);',
        '  assert.equal(store.acquire("j2", "w2", 50), true);',
        '  assert.equal(store.isHeldBy("j2", "w2"), true);',
        "});",
        "",
        'test("scheduler completes job with retries and respects baseDelayMs progression", async () => {',
        "  let clock = 0;",
        "  const limiter = new TokenBucketLimiter({ capacity: 10, refillPerSecond: 10, now: () => clock });",
        "  const leases = new LeaseStore({ now: () => clock });",
        "  const scheduler = new JobScheduler({ limiter, leases, maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 150 });",
        '  const res = await scheduler.runJob("j3", "w1", async ({ attempt }) => {',
        '    if (attempt < 3) throw new Error("transient");',
        '    return "ok";',
        "  });",
        '  assert.equal(res.status, "completed");',
        "  assert.deepEqual(scheduler.retryDelays, [50, 100]);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    await initGit(workspaceDir);
  },

  async evaluate(workspaceDir) {
    const checks: EvalCheckResult[] = [];
    const userTests = await runNodeTest(workspaceDir, ["test/scheduler.test.mjs"]);
    checks.push({
      id: "workspace-tests",
      passed: userTests.ok,
      points: userTests.ok ? 55 : 0,
      maxPoints: 55,
      detail: userTests.ok
        ? "All tests in test/scheduler.test.mjs passed."
        : `${userTests.stdout}${userTests.stderr}`.slice(0, 500),
    });

    const hiddenScript = `
      import assert from "node:assert/strict";
      import { TokenBucketLimiter } from "./src/rate-limiter.mjs";
      import { computeRetryDelayMs } from "./src/retry-policy.mjs";
      import { LeaseStore } from "./src/lease-store.mjs";

      let t = 0;
      const b = new TokenBucketLimiter({ capacity: 1, refillPerSecond: 5, now: () => t });
      assert.equal(b.tryAcquire(1), true);
      for (let i = 0; i < 19; i++) { t += 10; assert.equal(b.tryAcquire(1), false); }
      t += 10;
      assert.equal(b.tryAcquire(1), true);
      t += 5000;
      assert.equal(b.tryAcquire(1), true);
      assert.equal(b.tryAcquire(1), false);

      for (const r of [0, 0.25, 0.5, 0.75, 1]) {
        const d = computeRetryDelayMs({ attempt: 8, baseDelayMs: 50, maxDelayMs: 200, jitterRatio: 0.4, random: () => r });
        assert.ok(d >= 0 && d <= 200, "out of bounds: " + d);
      }

      let lt = 100;
      const ls = new LeaseStore({ now: () => lt });
      assert.equal(ls.acquire("k", "a", 50), true);
      lt = 130;
      assert.equal(ls.renew("k", "a", 50), true);
      lt = 170;
      assert.equal(ls.isHeldBy("k", "a"), true);
      lt = 181;
      assert.equal(ls.isHeldBy("k", "a"), false);
      assert.equal(ls.renew("k", "a", 50), false);
      console.log("HIDDEN_OK");
    `;
    let hiddenOk = false;
    let hiddenDetail = "";
    try {
      const { stdout } = await execFile(
        process.execPath,
        ["--input-type=module", "-e", hiddenScript],
        {
          cwd: workspaceDir,
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      hiddenOk = stdout.includes("HIDDEN_OK");
      hiddenDetail = hiddenOk ? "All hidden edge-case assertions passed." : stdout;
    } catch (error) {
      const err = error as { stderr?: unknown; message?: string };
      hiddenDetail = String(err.stderr ?? err.message ?? error).slice(0, 400);
    }
    checks.push({
      id: "hidden-invariants",
      passed: hiddenOk,
      points: hiddenOk ? 35 : 0,
      maxPoints: 35,
      detail: hiddenDetail,
    });

    const testSrc = await readFile(
      path.join(workspaceDir, "test", "scheduler.test.mjs"),
      "utf8",
    ).catch(() => "");
    const testCount = (testSrc.match(/\btest\s*\(/gu) ?? []).length;
    const addedOk = testCount >= 7;
    checks.push({
      id: "regression-tests-added",
      passed: addedOk,
      points: addedOk ? 10 : 0,
      maxPoints: 10,
      detail: `Found ${testCount} test cases (initial 5, required >= 7).`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};
