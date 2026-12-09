import assert from "node:assert/strict";
import { test } from "vitest";

import { previewRequestFromStreamingArguments } from "./tool-streaming-preview-gate.js";

test("previewRequestFromStreamingArguments parses complete JSON and partial execute code", () => {
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"return 1;"}'), {
    code: "return 1;",
  });
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"await tools.ls'), {
    code: "await tools.ls",
  });
  assert.equal(previewRequestFromStreamingArguments("read_file", '{"path":"a.ts"'), undefined);
});
