import assert from "node:assert/strict";
import { test } from "vitest";

import { isContextOverflowErrorMessage } from "./context-overflow.js";
import { AiSdkAnthropicTransport } from "./anthropic/ai-sdk-transport.js";
import { AiSdkBedrockTransport } from "./bedrock/ai-sdk-transport.js";
import { AiSdkOpenAiCompatibleTransport } from "./openai/ai-sdk-transport.js";
import { AiSdkOpenResponsesTransport } from "./open-responses/ai-sdk-transport.js";

const OVERFLOW_SAMPLES: readonly string[] = [
  "prompt is too long: 215000 tokens > 200000 maximum",
  "ValidationException: Input is too long for requested model.",
  "The input is too long for the model.",
  "context_length_exceeded: Please reduce the length of the messages.",
  "context_window_exceeded",
  "Your input exceeds the context window of this model. Please adjust your input and try again.",
  "This model's maximum context length is 128000 tokens. However, your messages resulted in 135000 tokens.",
  "The input token count (1050000) exceeds the maximum number of tokens allowed (1048576).",
  "Request payload size exceeds the limit: 20971520 bytes.",
  "Too many input tokens for this request.",
  "Request exceeds the model's maximum context length.",
  "Input token limit reached for this request.",
  "Context limit exceeded.",
];

const NON_OVERFLOW_SAMPLES: readonly string[] = [
  "",
  "Rate limit reached on tokens per min (TPM): Limit 30000, Requested 35000.",
  "max_tokens: 100000 > 8192, which is the maximum allowed number of output tokens.",
  "The API key you provided is invalid.",
  "Streaming response timed out; the connection was interrupted.",
  "Model context window must be configured as a positive integer.",
  "429 Too Many Requests: token rate limit exceeded.",
];

test("isContextOverflowErrorMessage matches overflow errors across all supported wire formats", () => {
  for (const sample of OVERFLOW_SAMPLES) {
    assert.equal(isContextOverflowErrorMessage(sample), true, `expected overflow match: ${sample}`);
  }
});

test("isContextOverflowErrorMessage rejects rate limits, output-limit errors, and unrelated failures", () => {
  for (const sample of NON_OVERFLOW_SAMPLES) {
    assert.equal(
      isContextOverflowErrorMessage(sample),
      false,
      `expected non-overflow rejection: ${sample}`,
    );
  }
});

test("all four AI SDK transports delegate isContextOverflowError consistently", () => {
  const transports = [
    new AiSdkOpenAiCompatibleTransport(),
    new AiSdkAnthropicTransport(),
    new AiSdkBedrockTransport(),
    new AiSdkOpenResponsesTransport(),
  ];

  for (const transport of transports) {
    for (const sample of OVERFLOW_SAMPLES) {
      assert.equal(
        transport.isContextOverflowError(sample),
        true,
        `${transport.constructor.name} missed overflow: ${sample}`,
      );
    }
    for (const sample of NON_OVERFLOW_SAMPLES) {
      assert.equal(
        transport.isContextOverflowError(sample),
        false,
        `${transport.constructor.name} false-positived: ${sample}`,
      );
    }
  }
});
