import assert from "node:assert/strict";
import { test } from "vitest";

import { extractActivePlanPathFromLlmHistory, parseCreatePlanPathFromToolOutput } from "./plans.js";

test("parseCreatePlanPathFromToolOutput parses JSON create_plan output and ignores legacy text", () => {
  assert.equal(
    parseCreatePlanPathFromToolOutput(
      JSON.stringify({
        action: "create_plan",
        path: "/tmp/spirit/plans/demo.md",
        chars: 42,
      }),
    ),
    "/tmp/spirit/plans/demo.md",
  );
  assert.equal(
    parseCreatePlanPathFromToolOutput("[plan]\npath: /tmp/spirit/plans/legacy.md"),
    undefined,
  );
  assert.equal(
    parseCreatePlanPathFromToolOutput(JSON.stringify({ action: "other", path: "/tmp/x.md" })),
    undefined,
  );
});

test("extractActivePlanPathFromLlmHistory returns the most recent JSON create_plan path", () => {
  const history = [
    { role: "user", content: "plan this" },
    {
      role: "tool",
      content: JSON.stringify({ action: "create_plan", path: "/tmp/plans/v1.md", chars: 10 }),
    },
    {
      role: "tool",
      content: [
        { text: JSON.stringify({ action: "create_plan", path: "/tmp/plans/v2.md", chars: 20 }) },
      ],
    },
  ];
  assert.equal(extractActivePlanPathFromLlmHistory(history), "/tmp/plans/v2.md");
});
