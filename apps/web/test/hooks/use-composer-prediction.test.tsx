/** @vitest-environment jsdom */

import "../components/setup";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { useComposerPrediction } from "@/hooks/composer/use-composer-prediction";
import { useComposerSend } from "@/hooks/composer/use-composer-send";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { ComposerPredictionInterest } from "@spiritagent/api/types";

const { api } = vi.hoisted(() => ({
  api: { setComposerPredictionInterest: vi.fn(async (_request: ComposerPredictionInterest) => {}) },
}));
vi.mock("@/hooks/useHostApi", () => ({ useHostApi: () => ({ api }) }));

test("typing hides a prediction, while Escape dismisses only the source turn across remounts", async () => {
  const prediction = { sourceTurnId: "first", suggestion: "Continue." };
  const usePane = ({ active = true, sessionId = "thread", turn = prediction } = {}) =>
    useComposerPrediction(sessionId, active, turn);
  const { result, rerender, unmount } = renderHook(usePane, {
    initialProps: { active: true, sessionId: "thread", turn: prediction },
  });
  expect(result.current?.suggestion).toBe(prediction.suggestion);
  rerender({ active: false, sessionId: "thread", turn: prediction });
  expect(result.current).toBeUndefined();
  rerender({ active: true, sessionId: "thread", turn: prediction });
  expect(result.current?.suggestion).toBe(prediction.suggestion);
  act(() => result.current!.onDismiss());
  expect(result.current).toBeUndefined();
  unmount();
  const reopened = renderHook(usePane, {
    initialProps: { active: true, sessionId: "thread", turn: prediction },
  });
  expect(reopened.result.current).toBeUndefined();
  reopened.rerender({ active: true, sessionId: "other", turn: prediction });
  expect(reopened.result.current?.suggestion).toBe(prediction.suggestion);
  reopened.rerender({
    active: true,
    sessionId: "thread",
    turn: { ...prediction, sourceTurnId: "second" },
  });
  expect(reopened.result.current?.suggestion).toBe(prediction.suggestion);
});

test("overlapping mounts release only their own interest after registration settles", async () => {
  const setInterest = api.setComposerPredictionInterest;
  setInterest.mockClear();
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  setInterest.mockImplementationOnce(() => pending);
  const first = renderHook(() => useComposerPrediction("session", true, undefined));
  first.unmount();
  const second = renderHook(() => useComposerPrediction("session", true, undefined));
  const [firstConsumer, secondConsumer] = setInterest.mock.calls.map(
    ([request]) => request.consumerId,
  );
  expect(firstConsumer).not.toBe(secondConsumer);
  expect(setInterest).toHaveBeenCalledTimes(2);
  await act(async () => resolve());
  expect(setInterest).toHaveBeenLastCalledWith({
    active: false,
    sessionId: "session",
    consumerId: firstConsumer,
  });
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(setInterest).toHaveBeenCalledTimes(4);
  expect(setInterest).toHaveBeenLastCalledWith({
    active: true,
    sessionId: "session",
    consumerId: secondConsumer,
  });
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(setInterest).toHaveBeenLastCalledWith({
    active: false,
    sessionId: "session",
    consumerId: secondConsumer,
  });
  await act(async () => window.dispatchEvent(new Event("pageshow")));
  expect(setInterest).toHaveBeenLastCalledWith({
    active: true,
    sessionId: "session",
    consumerId: expect.not.stringMatching(secondConsumer!),
  });
  second.unmount();
});

test("an accepted slash prediction submits as literal text", async () => {
  const sendMessage = vi.fn(async () => true);
  const applyForkSlash = vi.fn();
  const { result } = renderHook(() =>
    useComposerSend({
      runtime: { sendMessage } as unknown as DesktopRuntime,
      snapshot: null,
      isEmptySession: false,
      isPaneIsolated: false,
      composerLocalFileAttachments: [],
      pendingApproval: undefined,
      getLiveComposerSegments: () => [{ kind: "text", value: "/fork", literal: true }],
      resetComposerAfterSend: vi.fn(),
      applyForkSlash,
    }),
  );
  await act(async () => result.current.submitComposerMessage());
  expect(sendMessage).toHaveBeenCalledWith({ text: "/fork", literal: true });
  expect(applyForkSlash).not.toHaveBeenCalled();
});
