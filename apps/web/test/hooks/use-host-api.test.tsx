/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HostApi } from "@/host-api";

const { createHostApiMock } = vi.hoisted(() => ({
  createHostApiMock: vi.fn<() => Promise<HostApi>>(),
}));

vi.mock("@/host-api", () => ({
  createHostApi: createHostApiMock,
}));

import { resetHostApiStoreForTests, useHostApi, type HostApiState } from "@/hooks/useHostApi";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useHostApi singleton store", () => {
  beforeEach(() => {
    resetHostApiStoreForTests();
    createHostApiMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("shares a single HostApi instance across consumers and initializes late consumers synchronously", async () => {
    const deferred = createDeferred<HostApi>();
    const fakeApi = { kind: "web" } as unknown as HostApi;
    createHostApiMock.mockReturnValueOnce(deferred.promise);

    let stateA: HostApiState | undefined;
    let stateB: HostApiState | undefined;
    let stateLate: HostApiState | undefined;

    function ConsumerA() {
      stateA = useHostApi();
      return null;
    }

    function ConsumerB() {
      stateB = useHostApi();
      return null;
    }

    function LateConsumer() {
      stateLate = useHostApi();
      return null;
    }

    render(
      <>
        <ConsumerA />
        <ConsumerB />
      </>,
    );

    expect(createHostApiMock).toHaveBeenCalledTimes(1);
    expect(stateA?.ready).toBe(false);
    expect(stateB?.ready).toBe(false);

    await act(async () => {
      deferred.resolve(fakeApi);
      await Promise.resolve();
    });

    expect(stateA?.api).toBe(fakeApi);
    expect(stateB?.api).toBe(fakeApi);
    expect(stateA?.ready).toBe(true);
    expect(stateB?.kind).toBe("web");

    // Late-mounting consumer gets the ready HostApi synchronously on first render.
    render(<LateConsumer />);
    expect(stateLate?.api).toBe(fakeApi);
    expect(stateLate?.ready).toBe(true);
    expect(createHostApiMock).toHaveBeenCalledTimes(1);
  });

  it("ignores stale resolutions, rejections, and sync-throw microtasks from before resetHostApiStoreForTests", async () => {
    // 1) Stale resolution across reset must not clobber the next test's state.
    const staleResolveDeferred = createDeferred<HostApi>();
    const freshResolveDeferred = createDeferred<HostApi>();
    const staleApi = { kind: "electron" } as unknown as HostApi;
    const freshApi = { kind: "web" } as unknown as HostApi;

    createHostApiMock.mockReturnValueOnce(staleResolveDeferred.promise);
    let state1: HostApiState | undefined;
    function Consumer1() {
      state1 = useHostApi();
      return null;
    }
    const first = render(<Consumer1 />);
    expect(state1?.ready).toBe(false);

    first.unmount();
    resetHostApiStoreForTests();

    createHostApiMock.mockReturnValueOnce(freshResolveDeferred.promise);
    let state2: HostApiState | undefined;
    function Consumer2() {
      state2 = useHostApi();
      return null;
    }
    const second = render(<Consumer2 />);

    await act(async () => {
      staleResolveDeferred.resolve(staleApi);
      await Promise.resolve();
    });
    expect(state2?.ready).toBe(false);
    expect(state2?.api).toBeNull();

    await act(async () => {
      freshResolveDeferred.resolve(freshApi);
      await Promise.resolve();
    });
    expect(state2?.ready).toBe(true);
    expect(state2?.api).toBe(freshApi);

    second.unmount();
    resetHostApiStoreForTests();

    // 2) Stale rejection across reset must not inject an error into the next test.
    const staleRejectDeferred = createDeferred<HostApi>();
    const freshAfterRejectDeferred = createDeferred<HostApi>();
    createHostApiMock.mockReturnValueOnce(staleRejectDeferred.promise);

    function Consumer3() {
      useHostApi();
      return null;
    }
    const third = render(<Consumer3 />);
    third.unmount();
    resetHostApiStoreForTests();

    createHostApiMock.mockReturnValueOnce(freshAfterRejectDeferred.promise);
    let state4: HostApiState | undefined;
    function Consumer4() {
      state4 = useHostApi();
      return null;
    }
    const fourth = render(<Consumer4 />);

    await act(async () => {
      staleRejectDeferred.reject(new Error("Stale failure"));
      await Promise.resolve();
    });
    expect(state4?.error).toBe("");
    expect(state4?.ready).toBe(false);

    fourth.unmount();
    resetHostApiStoreForTests();

    // 3) Sync-throw microtask scheduled before reset must bail out after reset.
    createHostApiMock.mockImplementationOnce(() => {
      throw new Error("Sync init error");
    });
    function Consumer5() {
      useHostApi();
      return null;
    }
    const fifth = render(<Consumer5 />);
    fifth.unmount();
    resetHostApiStoreForTests();

    const freshAfterSyncThrowDeferred = createDeferred<HostApi>();
    createHostApiMock.mockReturnValueOnce(freshAfterSyncThrowDeferred.promise);
    let state6: HostApiState | undefined;
    let renderCount6 = 0;
    function Consumer6() {
      renderCount6 += 1;
      state6 = useHostApi();
      return null;
    }
    render(<Consumer6 />);
    const rendersBeforeMicrotask = renderCount6;

    await act(async () => {
      await Promise.resolve();
    });

    expect(state6?.error).toBe("");
    expect(state6?.ready).toBe(false);
    expect(renderCount6).toBe(rendersBeforeMicrotask);
  });
});
