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

test("partial execute previews keep literal spans and escapes across split arguments", () => {
  const prefix = '{"code":"const path = \\"dir\\\\file\\";\\n\\u0041';
  assert.deepEqual(previewRequestFromStreamingArguments("execute", prefix + "\\"), {
    code: 'const path = "dir\\file";\nA',
  });
  assert.deepEqual(previewRequestFromStreamingArguments("execute", prefix + "\\t}"), {
    code: 'const path = "dir\\file";\nA\t}',
  });
  assert.deepEqual(previewRequestFromStreamingArguments("execute", prefix + '", "other": 1} '), {
    code: 'const path = "dir\\file";\nA',
    other: 1,
  });
});
