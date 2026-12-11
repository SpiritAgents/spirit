import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { DEFAULT_IMAGE_GENERATION_SIZE, DEFAULT_VIDEO_GENERATION_DURATION } from "./ports.js";
import { parseRuntimeOwnedToolRequest } from "./runtime-tool-requests.js";

describe("parseRuntimeOwnedToolRequest", () => {
  test("parses canonical generate_image request with defaults and optional fields", () => {
    const parsed = parseRuntimeOwnedToolRequest({
      name: "generate_image",
      prompt: "  a red lantern  ",
      count: 2.9,
      output_format: "png",
      reasoning_strength: "high",
      response_format: "b64_json",
      reference_images: [" a.png ", "", 42, "b.png"],
    });

    assert.deepEqual(parsed, {
      kind: "generate_image",
      request: {
        prompt: "a red lantern",
        size: DEFAULT_IMAGE_GENERATION_SIZE,
        count: 2,
        outputFormat: "png",
        reasoningStrength: "high",
        responseFormat: "b64_json",
        referenceImages: [{ path: "a.png" }, { path: "b.png" }],
      },
    });
  });

  test("parses canonical generate_video request with default duration", () => {
    const parsed = parseRuntimeOwnedToolRequest({
      name: "generate_video",
      prompt: "waves on sand",
      aspect_ratio: "16:9",
      resolution: "1080p",
    });

    assert.deepEqual(parsed, {
      kind: "generate_video",
      request: {
        prompt: "waves on sand",
        duration: DEFAULT_VIDEO_GENERATION_DURATION,
        aspectRatio: "16:9",
        resolution: "1080p",
      },
    });
  });

  test("parses canonical subagent request and rejects dual-shape argumentsJson", () => {
    const parsed = parseRuntimeOwnedToolRequest({
      name: "subagent",
      prompt: "audit tests",
      model: "fast",
      sessionId: "sess-1",
      worktree: true,
    });
    assert.deepEqual(parsed, {
      kind: "subagent",
      request: {
        prompt: "audit tests",
        model: "fast",
        sessionId: "sess-1",
        worktree: true,
      },
    });

    const dualShape = parseRuntimeOwnedToolRequest({
      name: "subagent",
      argumentsJson: JSON.stringify({ prompt: "legacy shape" }),
    });
    assert.equal(dualShape, undefined);
  });

  test("parses finish_task with optional summary and ignores unrelated tools", () => {
    assert.deepEqual(parseRuntimeOwnedToolRequest({ name: "finish_task" }), {
      kind: "finish_task",
      summary: "",
    });
    assert.deepEqual(parseRuntimeOwnedToolRequest({ name: "finish_task", summary: " All done " }), {
      kind: "finish_task",
      summary: "All done",
    });
    assert.equal(parseRuntimeOwnedToolRequest({ name: "shell", command: "ls" }), undefined);
    assert.equal(parseRuntimeOwnedToolRequest(null), undefined);
  });
});
