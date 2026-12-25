import { createLlmMessageContentFromText, type LlmMessage } from "@spiritagent/agent-core";
import { expect, it, vi } from "vitest";

import { SessionTitleService } from "../src/session-title-service.js";

const first: LlmMessage = { role: "user", content: createLlmMessageContentFromText("first") };

it("normalizes the first title and ignores later turns", async () => {
  const service = new SessionTitleService();
  const generate = vi.fn(async () => '  "Split   Host   Service"   ');
  const onGenerated = vi.fn();
  const input = { sessionId: "session", generate, onGenerated };
  service.scheduleIfNeeded({ ...input, previousHistory: [] });
  await vi.waitFor(() => expect(onGenerated).toHaveBeenCalledExactlyOnceWith("Split Host Service"));
  service.scheduleIfNeeded({ ...input, previousHistory: [first] });
  await service.shutdown();
  expect(generate).toHaveBeenCalledTimes(1);
});

it("ignores superseded, cancelled and failed samples, even if the provider returns late", async () => {
  const warn = vi.fn();
  const service = new SessionTitleService(warn);
  const onGenerated = vi.fn();
  let complete!: (result: string) => void;
  const pending = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const signals: AbortSignal[] = [];
  const input = {
    sessionId: "session",
    previousHistory: [],
    generate(signal: AbortSignal) {
      signals.push(signal);
      return pending;
    },
    onGenerated,
  };
  service.scheduleIfNeeded(input);
  service.scheduleIfNeeded(input);
  expect(signals[0]!.aborted).toBe(true);
  expect(signals[1]!.aborted).toBe(false);
  service.cancel(input.sessionId);
  expect(signals[1]!.aborted).toBe(true);
  complete("Too late");
  service.scheduleIfNeeded({
    ...input,
    generate: async () => {
      throw new Error("unavailable");
    },
  });
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  await service.shutdown();
  expect(onGenerated).not.toHaveBeenCalled();
});
