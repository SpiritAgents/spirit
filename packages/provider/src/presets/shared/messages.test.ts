import { expect, it } from "vitest";

import { providerMessagesToAiSdkMessages } from "./messages.js";

it("preserves empty text, failures, and result order across text and mixed tool messages", async () => {
  const text = {
    type: "tool-result" as const,
    toolName: "read_file",
    toolCallId: "empty",
    output: "",
  };
  const error = { ...text, toolCallId: "error", output: "unavailable", isError: true };
  const converted = await providerMessagesToAiSdkMessages({
    messages: [
      { role: "tool", content: [text, error] },
      {
        role: "tool",
        content: [
          { ...text, toolCallId: "before" },
          { ...text, toolCallId: "media", output: [{ type: "image", asset: { id: "image" } }] },
          { ...error, toolCallId: "after" },
        ],
      },
    ],
    assets: {
      async read() {
        return { bytes: new Uint8Array([1]), mimeType: "image/png" };
      },
      async save() {
        throw new Error("Unexpected write");
      },
    },
  });

  const emptyResult = { ...text, output: { type: "text", value: "" } };
  const errorResult = {
    ...text,
    toolCallId: "error",
    output: { type: "error-text", value: "unavailable" },
  };
  expect(converted).toEqual([
    { role: "tool", content: [emptyResult, errorResult] },
    {
      role: "tool",
      content: [
        { ...emptyResult, toolCallId: "before" },
        {
          ...text,
          toolCallId: "media",
          output: {
            type: "content",
            value: [
              {
                type: "file",
                mediaType: "image/png",
                data: { type: "data", data: new Uint8Array([1]) },
              },
            ],
          },
        },
        { ...errorResult, toolCallId: "after" },
      ],
    },
  ]);
});

it("continues reading sibling assets when a tool result throws during conversion", async () => {
  const reads: string[] = [];
  const failure = new Error("Cannot read output");
  const result = { type: "tool-result" as const, toolName: "read_file" };
  const image = (id: string) => ({
    ...result,
    toolCallId: id,
    output: [{ type: "image" as const, asset: { id } }],
  });

  const conversion = providerMessagesToAiSdkMessages({
    messages: [
      {
        role: "tool",
        content: [
          image("before"),
          {
            ...result,
            toolCallId: "failed",
            get output(): string {
              throw failure;
            },
          },
          image("after"),
        ],
      },
    ],
    assets: {
      async read({ id }) {
        reads.push(id);
        throw new Error(`Missing asset ${id}`);
      },
      async save() {
        throw new Error("Unexpected write");
      },
    },
  });

  await expect(conversion).rejects.toBe(failure);
  expect(reads).toEqual(["before", "after"]);
});
