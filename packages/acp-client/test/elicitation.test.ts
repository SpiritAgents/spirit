import { expect, it, vi } from "vitest";
import { elicit } from "../src/elicitation.js";
import type { HarnessTurnRequest } from "@spiritagent/provider";
import type { CreateElicitationRequest } from "@agentclientprotocol/sdk";

const params: CreateElicitationRequest = {
  mode: "form",
  sessionId: "live",
  message: "Choose",
  toolCallId: "tool",
  requestedSchema: {
    type: "object",
    properties: {
      q1: {
        type: "string",
        title: "Which?",
        oneOf: [
          { const: "a", title: "A" },
          { const: "b", title: "B" },
        ],
      },
      q1_other: { type: "string", title: "Other" },
      q2: { type: "array", items: { type: "string", enum: ["docs", "src"] }, minItems: 1 },
      q3: { type: "integer", minimum: 1, maximum: 10 },
    },
  },
};
it("round trips structured answers and a companion free-text field", async () => {
  const askQuestions = vi.fn(async () => ({
    status: "answered" as const,
    answers: [
      { questionId: "q1", selectedOptionIds: [], customText: "C" },
      { questionId: "q2", selectedOptionIds: ["docs", "src"] },
      { questionId: "q3", selectedOptionIds: [], customText: "4" },
    ],
  }));
  const request = { askQuestions, signal: new AbortController().signal } as Pick<
    HarnessTurnRequest,
    "signal" | "askQuestions"
  >;
  expect(await elicit(request, params, "another")).toEqual({ action: "cancel" });
  expect(askQuestions).not.toHaveBeenCalled();
  expect(await elicit(request, params, "live")).toEqual({
    action: "accept",
    content: { q1_other: "C", q2: ["docs", "src"], q3: 4 },
  });
  expect(askQuestions).toHaveBeenCalledWith(
    {
      title: "Choose",
      questions: [
        expect.objectContaining({
          id: "q1",
          options: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        }),
        expect.objectContaining({ id: "q2", allowMultiple: true, allowCustomText: false }),
        expect.objectContaining({ id: "q3" }),
      ],
    },
    "tool",
  );
});
it("cancels an in-flight form and refuses values outside the schema", async () => {
  const controller = new AbortController();
  const request = {
    signal: controller.signal,
    askQuestions: async () => ({
      status: "answered" as const,
      answers: [{ questionId: "q1", selectedOptionIds: ["unlisted"] }],
    }),
  } as Pick<HarnessTurnRequest, "signal" | "askQuestions">;
  expect(await elicit(request, params, "live")).toEqual({ action: "cancel" });
  request.askQuestions = () => new Promise(() => {});
  const result = elicit(request, params, "live");
  controller.abort();
  expect(await result).toEqual({ action: "cancel" });
});

it("never turns a qualified choice into an unconditional answer", async () => {
  const answers = [
    { questionId: "q2", selectedOptionIds: ["docs"], customText: "Only public files" },
  ];
  const request = {
    signal: new AbortController().signal,
    askQuestions: async () => ({ status: "answered" as const, answers }),
  };
  expect(await elicit(request, params, "live")).toEqual({ action: "cancel" });
  answers[0] = { questionId: "q1", selectedOptionIds: ["a"], customText: "Only public files" };
  expect(await elicit(request, params, "live")).toEqual({
    action: "accept",
    content: { q1: "a", q1_other: "Only public files" },
  });
});

it("validates multi-select answers against the original schema in answer order", async () => {
  const answer = { questionId: "q2", selectedOptionIds: ["src", "docs"] };
  const request: Pick<HarnessTurnRequest, "signal" | "askQuestions"> = {
    signal: new AbortController().signal,
    async askQuestions({ questions }) {
      questions.find((q) => q.id === "q2")!.options!.push({ id: "extra", label: "Extra" });
      return { status: "answered", answers: [answer] };
    },
  };
  expect(await elicit(request, params, "live")).toEqual({
    action: "accept",
    content: { q2: ["src", "docs"] },
  });
  for (const ids of [
    ["docs", "docs"],
    ["docs", "extra"],
  ]) {
    answer.selectedOptionIds = ids;
    expect(await elicit(request, params, "live")).toEqual({ action: "cancel" });
  }
});
