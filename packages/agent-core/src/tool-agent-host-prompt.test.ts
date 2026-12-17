import assert from "node:assert/strict";
import { test } from "vitest";

import { buildToolAgentHostPrompt, buildToolAgentMessages } from "./tool-agent.js";
import { rebuildToolAgentStateAfterCompaction } from "./tool-agent-helpers.js";

test("a bare session sends only the host prompt before conversation history", () => {
  const historyMessages = [{ role: "user", content: "Hello" }];
  const model = "test-model";
  assert.deepEqual(buildToolAgentMessages({ model, historyMessages }), [
    { role: "system", content: buildToolAgentHostPrompt(model) },
    ...historyMessages,
  ]);
});

test("buildToolAgentMessages orders static sections before volatile sections", () => {
  const [system] = buildToolAgentMessages({
    historyMessages: [],
    model: "test-model",
    providerId: "test-provider",
    hostUiPromptSection: "HOST_UI_GUIDANCE_SECTION",
    enabledRules: [
      { id: "r1", scope: "workspace", title: "Rule", path: "AGENTS.md", content: "Follow rules" },
    ],
    enabledSkillCatalog: [
      { id: "s1", scope: "workspace", name: "skill-1", description: "desc", path: "skills/s1" },
    ],
    attribution: { commitEnabled: true, prEnabled: true },
    extensionSystemPrompts: [
      { extensionId: "ext1", extensionName: "Ext 1", content: "Extension instructions" },
    ],
    basicInfo: {
      workspaceRoot: "/repo",
      gitBranch: "feat/cache",
      sessionTranscript: "/data/sessions/s1",
      host: { kind: "Web", url: "http://127.0.0.1:5173" },
    },
    dreamsContextText: "Recent dream summary",
    mcpToolCatalog: {
      servers: [
        {
          name: "demo",
          displayName: "Demo",
          state: "ready",
          tools: [{ name: "lookup", description: "Lookup data" }],
          resources: [],
        },
      ],
      totalToolCount: 1,
      totalResourceCount: 0,
    },
  });

  const content =
    typeof system === "object" && system !== null && !Array.isArray(system)
      ? system.content
      : undefined;
  assert.ok(typeof content === "string");

  const expectedOrder = [
    "You are Spirit.",
    "HOST_UI_GUIDANCE_SECTION",
    "<rules>",
    "<skills_catalog>",
    "<attribution>",
    "<extensions>",
    "<basic_info>",
    "<dreams>",
    "<mcp_catalog>",
  ];

  let previousIndex = -1;
  for (const marker of expectedOrder) {
    const index = content.indexOf(marker);
    assert.ok(
      index > previousIndex,
      `Expected "${marker}" (${index}) after previous (${previousIndex})`,
    );
    previousIndex = index;
  }
});

test("rebuildToolAgentStateAfterCompaction preserves host UI guidance before dynamic blocks", () => {
  const initialMessages = buildToolAgentMessages({
    historyMessages: [],
    model: "test-model",
    hostUiPromptSection: "HOST_UI_GUIDANCE_SECTION",
    basicInfo: { workspaceRoot: "/repo", gitBranch: "main" },
  });
  const retryState = {
    messages: [...initialMessages, { role: "user", content: "hello" }],
    steps: 2,
  };

  const rebuilt = rebuildToolAgentStateAfterCompaction({
    history: [
      {
        role: "system",
        content: [{ type: "text", text: "<compact_summary>summary</compact_summary>" }],
      },
    ],
    userInput: "hello",
    retryState,
    model: "test-model",
    basicInfo: { workspaceRoot: "/repo", gitBranch: "main" },
    hostUiPromptSection: "HOST_UI_GUIDANCE_SECTION",
  });

  const system = rebuilt.messages[0];
  const content =
    typeof system === "object" && system !== null && !Array.isArray(system)
      ? system.content
      : undefined;
  assert.ok(typeof content === "string");
  assert.ok(content.includes("HOST_UI_GUIDANCE_SECTION"));
  assert.equal(content.split("HOST_UI_GUIDANCE_SECTION").length - 1, 1);
  assert.ok(content.indexOf("HOST_UI_GUIDANCE_SECTION") < content.indexOf("<basic_info>"));
});
