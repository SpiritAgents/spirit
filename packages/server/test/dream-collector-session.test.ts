import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";

import { toolNamesFromDefinitions } from "@spiritagent/agent-core";
import { setKeyringStoreForTests } from "@spiritagent/config/credentials";

import { createServerRuntime } from "../src/runtime-factory.js";
import { sessionFixture } from "./session-fixture.js";

test("dream collector scopes tool access to dream operations across metadata reloads", async () => {
  const { dataDir, workspaceRoot } = await sessionFixture();
  setKeyringStoreForTests({
    getPassword: () => undefined,
    setPassword: () => {},
    deletePassword: () => {},
  });
  onTestFinished(() => setKeyringStoreForTests(undefined));
  const result = await createServerRuntime({
    workspaceRoot,
    spiritDataDir: dataDir,
    sessionId: randomUUID(),
    hostKind: "desktop",
    approvalLevel: "default",
    sessionKind: "dream-collector",
    dreamScope: { workspaceRoot, gitBranch: "main" },
    dreamSourceSession: {
      sessionId: "11111111-1111-4111-8111-111111111111",
      displayName: "Source chat",
      savedAtUnixMs: Date.now(),
    },
    onEvent: () => {},
  });
  onTestFinished(() => result.dispose());

  const executor = result.toolExecutor;
  const toolNames = () => toolNamesFromDefinitions(executor.toolDefinitionsJson());
  const expected = toolNames();
  assert.deepEqual([...expected], ["execute"]);
  assert.deepEqual(
    executor
      .codeModeToolDescriptors()
      .map((descriptor) => descriptor.canonicalName)
      .sort(),
    ["dream_delete", "dream_list", "dream_read", "dream_record", "dream_update"],
  );
  assert.equal(result.enabledRules.length, 0);
  assert.equal(result.enabledSkillCatalog.length, 0);
  await result.reloadHostMetadata();
  assert.deepEqual(toolNames(), expected);
});
