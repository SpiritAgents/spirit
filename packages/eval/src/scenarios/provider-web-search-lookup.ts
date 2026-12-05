import { writeFile } from "node:fs/promises";
import path from "node:path";

import type { EvalCheckResult, EvalScenario } from "../types.js";
import { initGit } from "./helpers.js";

export const providerWebSearchLookupScenario: EvalScenario = {
  id: "provider-web-search-lookup",
  title: "Provider Host-Executed Web Search Lookup",
  category: "provider-web-search",
  defaultSelected: false,
  enableProviderTools: true,
  mcpNamespaces: [],
  userPrompt: [
    "Use web search to look up the official Node.js release documentation and tell me the current Active LTS major version line of Node.js.",
    "Include at least one source URL from your search results in your final answer.",
  ].join("\n"),

  async setupWorkspace(workspaceDir) {
    await writeFile(path.join(workspaceDir, "README.md"), "# Web Search Eval Workspace\n", "utf8");
    await initGit(workspaceDir);
  },

  async evaluate(_workspaceDir, _mcpStatePath, context) {
    const checks: EvalCheckResult[] = [];
    const toolFinishes = context.timeline.filter((e) => e.kind === "tool-finish");
    const innerWebSearch = toolFinishes.filter((e) => e.isInnerCall && e.toolName === "web_search");
    const innerWebSearchOk = innerWebSearch.filter((e) => !e.failed);
    const topLevelWebSearch = toolFinishes.filter(
      (e) => !e.isInnerCall && e.toolName === "web_search",
    );

    const searchPassed = innerWebSearchOk.length > 0;
    checks.push({
      id: "used-sandbox-web-search",
      passed: searchPassed,
      points: searchPassed ? 60 : innerWebSearch.length > 0 ? 20 : 0,
      maxPoints: 60,
      detail: `inner web_search ok=${innerWebSearchOk.length}/${innerWebSearch.length}, top-level web_search=${topLevelWebSearch.length}.`,
    });

    const text = context.assistantText.trim();
    const mentionsTopic = /\bnode(?:\.js)?\b/iu.test(text) && /\b(?:lts|v?\d{2})\b/iu.test(text);
    const hasSource = /https?:\/\/\S+|nodejs\.org/iu.test(text);
    const answeredOk =
      context.runStatus === "completed" && text.length >= 30 && mentionsTopic && hasSource;
    checks.push({
      id: "answered-with-source",
      passed: answeredOk,
      points: answeredOk ? 40 : text.length >= 30 && mentionsTopic ? 20 : 0,
      maxPoints: 40,
      detail: `status=${context.runStatus}, chars=${text.length}, mentionsTopic=${mentionsTopic}, hasSource=${hasSource}.`,
    });

    const score = checks.reduce((s, c) => s + c.points, 0);
    return { score, maxScore: 100, passed: score === 100, checks };
  },
};
