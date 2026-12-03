import assert from "node:assert/strict";
import { test } from "vitest";

import { buildToolAgentHostPrompt, buildToolAgentMessages } from "./tool-agent.js";
import { rebuildOpenAiToolAgentStateAfterCompaction } from "./openai/tool-agent-helpers.js";

test("buildToolAgentHostPrompt points product questions at the official site", () => {
  const prompt = buildToolAgentHostPrompt("test-model", "test-provider");
  assert.match(prompt, /official site is https:\/\/spirit\.dev/);
  assert.match(prompt, /https:\/\/spirit\.dev\/llms\.txt/);
  assert.match(prompt, /https:\/\/spirit\.dev\/docs/);
  assert.match(prompt, /combine official documentation with relevant local evidence/);
  assert.match(prompt, /configuration inspected with the user's permission/);
  assert.match(prompt, /multi-provider AI agent/);
  assert.ok(prompt.startsWith("You are Spirit."));
});

test("buildToolAgentHostPrompt keeps the web_fetch line when explicitly enabled", () => {
  const prompt = buildToolAgentHostPrompt("test-model", "test-provider", {
    webFetchEnabled: true,
  });
  assert.match(prompt, /https:\/\/spirit\.dev\/llms\.txt/);
});

test("buildToolAgentHostPrompt drops the web_fetch line when web fetch is opted out", () => {
  const prompt = buildToolAgentHostPrompt("test-model", "test-provider", {
    webFetchEnabled: false,
  });
  assert.match(prompt, /official site is https:\/\/spirit\.dev/);
  assert.doesNotMatch(prompt, /llms\.txt/);
  assert.doesNotMatch(prompt, /web_fetch/);
  assert.match(prompt, /installed package contents/);
});

test("buildToolAgentMessages includes host UI guidance in the static prefix without legacy transport sections", () => {
  const [system] = buildToolAgentMessages({
    historyMessages: [],
    model: "test-model",
    hostUiPromptSection: "Host UI guidance",
  });
  const content =
    typeof system === "object" && system !== null && !Array.isArray(system)
      ? system.content
      : undefined;
  assert.ok(typeof content === "string");
  assert.ok(content.includes("Host UI guidance"));
  assert.ok(content.indexOf("Host UI guidance") < content.indexOf("<agent_mode>"));
  assert.doesNotMatch(content, /File edits on this transport|Web search on this transport/);
});

test("buildToolAgentMessages orders static sections before session-toggleable and volatile sections", () => {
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
    planMetadata: { path: "/repo/.spirit/plan.md", exists: false, agentMode: "agent" },
    loopEnabled: true,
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
      truncated: false,
      totalToolCount: 1,
      resourcesTruncated: false,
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
    "<agent_mode>",
    "<loop_mode>",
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

test("rebuildOpenAiToolAgentStateAfterCompaction preserves host UI guidance before dynamic blocks", () => {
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

  const rebuilt = rebuildOpenAiToolAgentStateAfterCompaction(
    [
      {
        role: "system",
        content: [{ type: "text", text: "<compact_summary>summary</compact_summary>" }],
      },
    ],
    "hello",
    retryState,
    "/repo",
    [],
    [],
    "test-model",
    undefined,
    [],
    undefined,
    { workspaceRoot: "/repo", gitBranch: "main" },
    "HOST_UI_GUIDANCE_SECTION",
  );

  const system = rebuilt.messages[0];
  const content =
    typeof system === "object" && system !== null && !Array.isArray(system)
      ? system.content
      : undefined;
  assert.ok(typeof content === "string");
  assert.ok(content.includes("HOST_UI_GUIDANCE_SECTION"));
  assert.equal(content.split("HOST_UI_GUIDANCE_SECTION").length - 1, 1);
  assert.ok(content.indexOf("HOST_UI_GUIDANCE_SECTION") < content.indexOf("<agent_mode>"));
  assert.ok(content.indexOf("<agent_mode>") < content.indexOf("<basic_info>"));
});
