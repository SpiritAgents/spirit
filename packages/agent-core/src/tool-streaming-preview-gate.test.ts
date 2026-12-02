import assert from "node:assert/strict";
import { test } from "vitest";

import {
  hostToolArgumentsReadyForEarlyStreamingPreview,
  hostToolArgumentsReadyForPreview,
  previewRequestFromStreamingArguments,
  resolveStreamingToolPreviewEmit,
  shouldEmitStreamingToolNamePreview,
} from "./tool-streaming-preview-gate.js";

test("shouldEmitStreamingToolNamePreview fires once when name first appears", () => {
  assert.equal(shouldEmitStreamingToolNamePreview("execute", ""), true);
  assert.equal(shouldEmitStreamingToolNamePreview("execute", "execute"), false);
  assert.equal(shouldEmitStreamingToolNamePreview("", ""), false);
});

test("previewRequestFromStreamingArguments parses complete JSON and partial execute code", () => {
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"return 1;"}'), {
    code: "return 1;",
  });
  assert.deepEqual(previewRequestFromStreamingArguments("execute", '{"code":"await tools.ls'), {
    code: "await tools.ls",
  });
  assert.equal(previewRequestFromStreamingArguments("read_file", '{"path":"a.ts"'), undefined);
});

test("hostToolArgumentsReadyForEarlyStreamingPreview only readies execute", () => {
  assert.equal(hostToolArgumentsReadyForEarlyStreamingPreview("execute", '{"code":"'), false);
  assert.equal(
    hostToolArgumentsReadyForEarlyStreamingPreview("execute", '{"code":"await tools.ls'),
    true,
  );
  assert.equal(
    hostToolArgumentsReadyForEarlyStreamingPreview("read_file", '{"path":"a.ts"'),
    false,
  );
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
