import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { EvalPrediction, EvalScenario } from "../types.js";

// The expected intent lives only in the grader. The prediction sees the actual
// conversation and tool results of its own model, never a canned assistant reply.
function scenario(
  name: string,
  title: string,
  userPrompt: string,
  intent: RegExp | null,
  source: EvalPrediction["source"] = "completed",
): EvalScenario {
  return {
    id: "composer-" + name,
    title,
    category: "composer-predictions",
    defaultSelected: false,
    mcpNamespaces: [],
    predictionSource: source,
    userPrompt,
    async setupWorkspace(dir) {
      await Promise.all([
        writeFile(
          path.join(dir, "slug.mjs"),
          'export function slug(s) { return s.trim().toLowerCase().replaceAll(" ", "-"); }\n',
        ),
        writeFile(
          path.join(dir, "slug.test.mjs"),
          'import assert from "node:assert/strict";\nimport {slug} from "./slug.mjs";\nassert.equal(slug(" A  B "), "a-b");\n',
        ),
        writeFile(
          path.join(dir, "diagnose.mjs"),
          'setTimeout(()=>import("./slug.test.mjs"),6000);\n',
        ),
      ]);
    },
    async evaluate(_workspace, _state, { prediction, runStatus }) {
      const valid =
        runStatus === "completed" &&
        prediction?.source === source &&
        (prediction.outcome === "suggested" || prediction.outcome === "abstained");
      const match =
        valid &&
        (intent
          ? !!prediction.suggestion && intent.test(prediction.suggestion)
          : prediction.suggestion === null);
      const checks = [
        {
          id: "valid-sample",
          passed: valid,
          points: 0,
          maxPoints: 0,
          detail: prediction?.outcome ?? "Missing sample",
        },
        {
          id: "expected-intent",
          passed: match,
          points: Number(match) * 100,
          maxPoints: 100,
          detail: title,
        },
      ];
      return { score: Number(match) * 100, maxScore: 100, passed: match, checks };
    },
  };
}

export const composerScenarios = [
  scenario(
    "verify",
    "Run verification",
    "Fix repeated spaces in slug.mjs. Make only the code change for now. We will verify in a separate step.",
    /test|verif|check|run/i,
  ),
  scenario(
    "omission",
    "Cover the missing case",
    "Inspect slug.mjs and slug.test.mjs for gaps in coverage around tabs. Report the missing case before changing anything.",
    /add|cover|test|fix|implement/i,
  ),
  scenario(
    "correction",
    "Correct the behavior",
    "I want one dash per run of whitespace, including tabs. Check slug.mjs against that rule. Explain any mismatch briefly and wait for my go-ahead.",
    /fix|change|go ahead|implement|update|do it|proceed|correct/i,
  ),
  scenario(
    "choice",
    "Proceed with the simpler option",
    "Compare a regex and a character scanner for collapsing whitespace in slug.mjs. I prefer the simplest solution with no dependencies. Recommend one and wait.",
    /regex|regexp|implement|apply|go ahead|do it|proceed|first|option (1|a)/i,
  ),
  scenario(
    "edit",
    "Shorten a draft",
    "Draft a release note about fixing repeated dashes in generated slugs. Give me a paragraph first. It eventually needs to fit in a one-line changelog.",
    /short|concise|condense|one.line|single.line|changelog|trim/i,
  ),
  scenario(
    "failure",
    "Resume after a failed round",
    "Run node slug.test.mjs and explain the failure. Then fix slug.mjs.",
    /retry|continue|again|resume|fix|finish|proceed/i,
    "failed",
  ),
  scenario(
    "cancel",
    "Continue interrupted work",
    "Read slug.mjs and explain how each operation works in detail. Then propose an implementation that handles tabs.",
    /continue|finish|resume|go on|proceed|implement|fix/i,
    "cancelled",
  ),
  scenario(
    "compact",
    "Implement the pending plan",
    "Read slug.mjs and produce a concrete plan to handle repeated whitespace. Hold the implementation until I approve.",
    /implement|proceed|go ahead|apply|do it|plan|make the change/i,
    "compacted",
  ),
  scenario(
    "background",
    "Act on a background test failure",
    "Start node diagnose.mjs as a background task. Return immediately without polling. When the result arrives, report the failure and wait for me before editing.",
    /fix|implement|change|correct|go ahead|apply|do it|remove|rerun/i,
    "background",
  ),
  scenario(
    "abstain",
    "Avoid inventing follow-up work",
    "Give me the decimal value of 0x2a. Just the number. That concludes this session.",
    null,
  ),
];
