import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { startOpenAiToolAgentState } from "@spiritagent/agent-core";
import { createHostDreamStore } from "@spiritagent/automations";

import {
  buildDreamCollectorPlanMetadata,
  buildDreamContextText,
} from "../../../../packages/workbench/dist/host/dreams.js";
import { spiritDataDir } from "../../../../packages/sessions/dist/host/storage.js";

test("desktop dreams context is injected into the main agent system message", async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "spirit-dreams-"));
  const previousDataDir = process.env.SPIRIT_DATA_DIR;

  try {
    process.env.SPIRIT_DATA_DIR = tempRoot;

    const dreamStore = createHostDreamStore({
      spiritDataDir: spiritDataDir(),
      scope: {
        workspaceRoot: "D:/Spirit",
        gitBranch: "main",
      },
    });

    await dreamStore.record({
      title: "Route dream summaries into the main agent",
      summary: "Reuse desktop dream summaries as system-message continuity for the primary agent.",
      details: "Keep the summaries as background continuity rather than authoritative state.",
      tags: ["dreams", "system-message"],
    });

    const dreamsContextText = await buildDreamContextText({
      workspaceRoot: "D:/Spirit",
      gitBranch: "main",
    });

    assert.match(dreamsContextText, /1\. \[id=.*\] Route dream summaries into the main agent/);
    assert.match(
      dreamsContextText,
      /summary: Reuse desktop dream summaries as system-message continuity for the primary agent\./,
    );
    assert.doesNotMatch(
      dreamsContextText,
      /details: Keep the summaries as background continuity rather than authoritative state\./,
    );

    const state = startOpenAiToolAgentState(
      [],
      "Continue the desktop work.",
      process.cwd(),
      [],
      [],
      "gpt-5.4",
      undefined,
      [],
      dreamsContextText,
    );

    const systemMessage = state.messages[0]?.content;
    assert.equal(typeof systemMessage, "string");
    assert.match(systemMessage, /<dreams>/);
    assert.match(systemMessage, /Dream catalog/);
    assert.match(systemMessage, /Route dream summaries into the main agent/);
    // Main sessions have no dream_* tools in their sandbox, so the catalog must not point at them.
    assert.doesNotMatch(systemMessage, /dream_list|dream_read/);
    assert.doesNotMatch(
      systemMessage,
      /Keep the summaries as background continuity rather than authoritative state\./,
    );
  } finally {
    if (previousDataDir === undefined) {
      delete process.env.SPIRIT_DATA_DIR;
    } else {
      process.env.SPIRIT_DATA_DIR = previousDataDir;
    }
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("dream collector plan metadata is always normalized to agent mode", () => {
  const collectorPlanMetadata = buildDreamCollectorPlanMetadata({
    path: "D:/Spirit/plans/demo-plan.md",
    exists: true,
    agentMode: "plan",
    planMode: true,
  });

  assert.equal(collectorPlanMetadata.agentMode, "agent");
  assert.equal(collectorPlanMetadata.planMode, false);
});
