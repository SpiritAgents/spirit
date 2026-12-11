import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { startToolAgentStateFromHistory } from "@spiritagent/agent-core";
import { createHostDreamStore } from "@spiritagent/automations";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";

import { buildDreamContextText } from "./dreams.js";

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

    const state = startToolAgentStateFromHistory({
      history: [],
      userInput: "Continue the desktop work.",
      enabledRules: [],
      enabledSkillCatalog: [],
      model: "demo-model",
      extensionSystemPrompts: [],
      dreamsContextText,
    });

    const firstMessage = state.messages[0];
    const systemMessage =
      firstMessage && typeof firstMessage === "object" && !Array.isArray(firstMessage)
        ? firstMessage.content
        : undefined;
    assert.equal(typeof systemMessage, "string");
    assert.match(systemMessage as string, /<dreams>/);
    assert.match(systemMessage as string, /Dream catalog/);
    assert.match(systemMessage as string, /Route dream summaries into the main agent/);
    // Main sessions have no dream_* tools in their sandbox, so the catalog must not point at them.
    assert.doesNotMatch(systemMessage as string, /dream_list|dream_read/);
    assert.doesNotMatch(
      systemMessage as string,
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
