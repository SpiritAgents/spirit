/** @vitest-environment jsdom */

import "../components/setup";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useSubagentViewer } from "@/hooks/useSubagentViewer";

test("changing roots drops nested navigation and ignores a late child response", async () => {
  const pending = Promise.withResolvers<boolean>();
  const target = vi.fn(async (id: string | null, _signal?: AbortSignal) =>
    id === "nested" ? pending.promise : true,
  );
  const { result, rerender } = renderHook((root) => useSubagentViewer(root, target), {
    initialProps: "first",
  });
  await act(() => result.current.open("child"));
  const opening = result.current.open("nested");
  rerender("second");
  expect(result.current.active).toBe(false);
  expect(target.mock.calls[1]?.[1]?.aborted).toBe(true);
  await act(() => result.current.open("other"));
  await act(async () => {
    pending.resolve(true);
    await opening;
  });
  expect(result.current.toolCallId).toBe("other");
  await act(() => result.current.back());
  expect(target.mock.calls.map(([id]) => id)).toEqual(["child", "nested", "other", null]);
});

test("back returns to the parent and closes the viewer if the next ancestor is unavailable", async () => {
  const target = vi.fn(async (_id: string | null) => true);
  const { result } = renderHook(() => useSubagentViewer("root", target));
  for (const id of ["first", "second", "third"]) {
    await act(() => result.current.open(id));
  }
  await act(() => result.current.back());
  expect(result.current.toolCallId).toBe("second");
  target.mockResolvedValueOnce(false);
  await act(() => result.current.back());
  expect(result.current.active).toBe(false);
  expect(target.mock.calls.map(([id]) => id)).toEqual([
    "first",
    "second",
    "third",
    "second",
    "first",
    null,
  ]);
});
