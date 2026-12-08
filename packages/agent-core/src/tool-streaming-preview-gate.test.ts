import assert from "node:assert/strict";
import { test } from "vitest";

import {
  hostToolArgumentsReadyForPreview,
  previewRequestFromStreamingArguments,
  resolveStreamingToolPreviewEmit,
} from "./tool-streaming-preview-gate.js";

test("previewRequestFromStreamingArguments parses complete JSON and partial execute code", () => {
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"return 1;"}'), {
    code: "return 1;",
  });
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"await tools.ls'), {
    code: "await tools.ls",
  });
  assert.equal(previewRequestFromStreamingArguments("read_file", '{"path":"a.ts"'), undefined);
});

test("hostToolArgumentsReadyForPreview requires non-empty execute code or non-empty string field", () => {
  assert.equal(hostToolArgumentsReadyForPreview("execute", '{"code":"   "}'), false);
  assert.equal(hostToolArgumentsReadyForPreview("execute", '{"code":"return 1"}'), true);
  assert.equal(hostToolArgumentsReadyForPreview("web_search", '{"query":"spirit"}'), true);
  assert.equal(hostToolArgumentsReadyForPreview("web_search", "{}"), false);
});

test("resolveStreamingToolPreviewEmit streams execute scripts in bounded steps", () => {
  const first = resolveStreamingToolPreviewEmit("execute", '{"code":"await tools.ls', {
    readyPreviewEmitted: false,
  });
  assert.equal(first.emit, true);

  const sameStep = resolveStreamingToolPreviewEmit(
    "execute",
    '{"code":"await tools.ls({',
    first.nextState,
  );
  assert.equal(sameStep.emit, false);

  const nextStep = resolveStreamingToolPreviewEmit(
    "execute",
    `{"code":"await tools.ls({ path: \\"src\\" });\\nawait tools.read_file({`,
    first.nextState,
  );
  assert.equal(nextStep.emit, true);
});
