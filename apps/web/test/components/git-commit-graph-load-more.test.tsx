/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { GitCommitGraph } from "@/components/git-commit-graph";
import type { GitCommitRecord, GitHistorySnapshot } from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

type MockObserverInstance = {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Element[];
  disconnected: boolean;
  emit(isIntersecting: boolean): void;
};

function makeHistory(oids: string[], hasMore: boolean): GitHistorySnapshot {
  const commits: GitCommitRecord[] = oids.map((oid, index) => ({
    oid,
    parents: index + 1 < oids.length ? [oids[index + 1]!] : [],
    subject: `Commit ${oid}`,
    author: "Test Author",
    authoredAt: "2026-01-01T00:00:00Z",
    refs: [],
  }));
  return {
    isRepository: true,
    commits,
    logCommits: commits,
    hasMore,
    rows: commits.map((commit) => ({
      commit,
      lane: 0,
      laneCount: 1,
      passingLanes: [],
      mergeLanes: [],
    })),
  };
}

describe("GitCommitGraph load-more sentinel lifecycle", () => {
  let observers: MockObserverInstance[] = [];
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    observers = [];
    globalThis.IntersectionObserver = class MockIntersectionObserver {
      readonly root: Element | Document | null = null;
      readonly rootMargin: string = "";
      readonly scrollMargin: string = "";
      readonly thresholds: ReadonlyArray<number> = [];
      private readonly instance: MockObserverInstance;

      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.root = options?.root ?? null;
        this.rootMargin = options?.rootMargin ?? "";
        this.instance = {
          callback,
          options,
          observed: [],
          disconnected: false,
          emit: (isIntersecting: boolean) => {
            const target = this.instance.observed[0];
            if (!target || this.instance.disconnected) {
              return;
            }
            callback(
              [
                {
                  isIntersecting,
                  target,
                  boundingClientRect: target.getBoundingClientRect(),
                  intersectionRatio: isIntersecting ? 1 : 0,
                  intersectionRect: target.getBoundingClientRect(),
                  rootBounds: null,
                  time: 0,
                } as IntersectionObserverEntry,
              ],
              this as unknown as IntersectionObserver,
            );
          },
        };
        observers.push(this.instance);
      }

      observe(target: Element) {
        this.instance.observed.push(target);
      }

      unobserve(target: Element) {
        this.instance.observed = this.instance.observed.filter((item) => item !== target);
      }

      disconnect() {
        this.instance.disconnected = true;
      }

      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    };
  });

  afterEach(() => {
    globalThis.IntersectionObserver = originalIntersectionObserver;
  });

  test("re-observes remounted sentinel after loading early return even when rows.length is unchanged", () => {
    const history = makeHistory(["aaa111", "bbb222"], true);
    const onLoadMore = vi.fn();

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading={false}
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(observers).toHaveLength(1);
    const firstObserver = observers[0]!;
    expect(firstObserver.observed).toHaveLength(1);
    expect(firstObserver.disconnected).toBe(false);

    // Early return unmounts ScrollArea and sentinel.
    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );
    expect(firstObserver.disconnected).toBe(true);

    // Returning from loading with the same rows.length must attach a fresh observer to the new sentinel.
    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading={false}
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(observers).toHaveLength(2);
    const secondObserver = observers[1]!;
    expect(secondObserver.disconnected).toBe(false);
    expect(secondObserver.observed).toHaveLength(1);

    act(() => {
      secondObserver.emit(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  test("re-observes sentinel after error early return clears", () => {
    const history = makeHistory(["aaa111", "bbb222"], true);
    const onLoadMore = vi.fn();

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading={false}
            error="Transient git error"
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(observers).toHaveLength(0);

    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading={false}
            error={undefined}
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(observers).toHaveLength(1);
    act(() => {
      observers[0]!.emit(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  test("does not permanently lock load-more when onLoadMore does not toggle loadingMore", () => {
    const history = makeHistory(["aaa111", "bbb222"], true);
    const onLoadMore = vi.fn();

    render(
      <TooltipProvider>
        <UiTestProviders>
          <GitCommitGraph
            history={history}
            loading={false}
            hasMore
            loadingMore={false}
            onLoadMore={onLoadMore}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const observer = observers[0]!;
    act(() => {
      observer.emit(true);
      observer.emit(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Leaving and re-entering the viewport triggers onLoadMore again even though loadingMore stayed false.
    act(() => {
      observer.emit(false);
      observer.emit(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
