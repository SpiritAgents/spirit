import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { composerScenarios } from "./composer-predictions.js";

it("starts with a runnable fixture that fails only on repeated whitespace", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "composer-eval-"));
  try {
    const scenario = composerScenarios.find((s) => s.predictionSource === "background")!;
    await scenario.setupWorkspace(cwd, path.join(cwd, "mcp.json"), { dataDir: cwd, stateDir: cwd });
    const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
    expect(run("--check", "diagnose.mjs").status).toBe(0);
    const result = run("slug.test.mjs");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ERR_ASSERTION");
    expect(result.stderr).toContain("a--b");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
