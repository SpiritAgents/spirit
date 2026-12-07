import assert from "node:assert/strict";
import { test } from "vitest";

import {
  abortCodeCompletionCommand,
  clearCodeCompletionStateForWorkspace,
  recordCodeCompletionFileStateCommand,
  requestCodeCompletionCommand,
  resetCodeCompletionJournalCommand,
} from "../../../../packages/code-completion/dist/commands.js";
import { defaultAgentsConfig } from "../../../../packages/sessions/dist/host/storage.js";

const workspaceRoot = "/tmp/code-completion-test";

function baseConfig(overrides = {}) {
  return {
    agents: {
      ...defaultAgentsConfig(),
      ...overrides,
    },
  };
}

test("requestCodeCompletionCommand returns empty when provider resolver returns undefined", async () => {
  const result = await requestCodeCompletionCommand(
    {
      workspaceRoot,
      config: baseConfig(),
      resolveCodeCompletionProvider: async () => undefined,
    },
    {
      relativePath: "src/a.ts",
      languageId: "typescript",
      documentText: "const a = 1;",
      cursorLine: 1,
      cursorColumn: 12,
    },
  );
  assert.deepEqual(result, { operations: [] });
});

test("requestCodeCompletionCommand returns empty when code completion disabled", async () => {
  let resolverCalled = false;
  const result = await requestCodeCompletionCommand(
    {
      workspaceRoot,
      config: baseConfig({ codeCompletion: { enabled: false } }),
      resolveCodeCompletionProvider: async () => {
        resolverCalled = true;
        return undefined;
      },
    },
    {
      relativePath: "src/a.ts",
      languageId: "typescript",
      documentText: "const a = 1;",
      cursorLine: 1,
      cursorColumn: 12,
    },
  );
  assert.equal(resolverCalled, false);
  assert.deepEqual(result, { operations: [] });
});

test("requestCodeCompletionCommand forwards requests to injected ProviderJsonSchemaCapability", async () => {
  const captured = [];
  const result = await requestCodeCompletionCommand(
    {
      workspaceRoot: `${workspaceRoot}-provider`,
      config: baseConfig(),
      resolveCodeCompletionProvider: async () => ({
        modelName: "fixture-fast",
        providerDisplayName: "Fixture Engine",
        jsonSchema: {
          async generate(request) {
            captured.push(request);
            return {
              value: {
                operations: [
                  {
                    kind: "insert",
                    startLine: 1,
                    startColumn: 12,
                    endLine: 1,
                    endColumn: 12,
                    text: " + 2;",
                  },
                ],
              },
            };
          },
        },
      }),
    },
    {
      relativePath: "src/a.ts",
      languageId: "typescript",
      documentText: "const a = 1",
      cursorLine: 1,
      cursorColumn: 12,
    },
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0].purpose, "code-completion");
  assert.equal(captured[0].model.name, "fixture-fast");
  assert.equal(result.operations.length, 1);
  assert.equal(result.operations[0].text, " + 2;");
});

test("record and reset journal commands do not throw", () => {
  const context = {
    workspaceRoot: `${workspaceRoot}-journal`,
    config: baseConfig(),
    resolveCodeCompletionProvider: async () => undefined,
  };
  recordCodeCompletionFileStateCommand(context, {
    relativePath: "src/a.ts",
    baselineText: "a",
    currentText: "b",
  });
  resetCodeCompletionJournalCommand(context);
  abortCodeCompletionCommand(context.workspaceRoot);
});

test("clearCodeCompletionStateForWorkspace drops journal after record", () => {
  const root = `${workspaceRoot}-clear`;
  const context = {
    workspaceRoot: root,
    config: baseConfig(),
    resolveCodeCompletionProvider: async () => undefined,
  };
  recordCodeCompletionFileStateCommand(context, {
    relativePath: "src/a.ts",
    baselineText: "a",
    currentText: "b",
  });
  clearCodeCompletionStateForWorkspace(root);
  resetCodeCompletionJournalCommand(context);
});
