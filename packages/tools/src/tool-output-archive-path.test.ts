import assert from "node:assert/strict";
import { test } from "vitest";

import { isToolOutputArchivePath } from "./tool-output-archive-path.js";

test("isToolOutputArchivePath matches a session's tool output archives", () => {
  assert.equal(
    isToolOutputArchivePath(
      "C:\\Users\\pc\\AppData\\Roaming\\Spirit\\sessions\\sess\\tool-outputs\\call_1.txt",
    ),
    true,
  );
  assert.equal(isToolOutputArchivePath("/tmp/sessions/sess/tool-outputs/call_1.txt"), true);
  assert.equal(isToolOutputArchivePath("/tmp/sessions/sess/tasks/shell-task_1.log"), false);
  assert.equal(isToolOutputArchivePath("src/App.tsx"), false);
});
