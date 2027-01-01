/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Suspense, useCallback, useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  LazyChunkErrorBoundary,
  LazyMountSentinel,
  createRetryableLazy,
} from "@/components/lazy-chunk-error-boundary";
import { useApprovalPreviewDemo } from "@/hooks/useApprovalPreviewDemo";
import { useCompactionUiDemo } from "@/hooks/useCompactionUiDemo";
import { useLongConversationListDemo } from "@/hooks/useLongConversationListDemo";
import { useToolCardPreviewDemo } from "@/hooks/useToolCardPreviewDemo";
import { containsPotentialMathSyntax } from "@/lib/lazy-katex-styles";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LazyChunkErrorBoundary and createRetryableLazy", () => {
  test("recovers from a failed dynamic import on Retry and keeps reset() a no-op once loaded", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let attempts = 0;
    const handle = createRetryableLazy(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Chunk fetch failed");
      }
      return {
        default: ({ label }: { label: string }) => <div data-testid="recovered-chunk">{label}</div>,
      };
    });

    const onErrorChange = vi.fn();
    const LazyComponent = handle.Component;

    function Harness() {
      const [retryEpoch, setRetryEpoch] = useState(0);
      const handleRetry = useCallback(() => {
        handle.reset();
        setRetryEpoch((epoch) => epoch + 1);
      }, []);
      return (
        <LazyChunkErrorBoundary
          key={retryEpoch}
          onRetry={handleRetry}
          onErrorChange={onErrorChange}
        >
          <Suspense fallback={<div data-testid="chunk-loading">Loading</div>}>
            <LazyComponent label="Loaded OK" />
          </Suspense>
        </LazyChunkErrorBoundary>
      );
    }

    render(<Harness />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Chunk fetch failed");
    expect(onErrorChange).toHaveBeenCalledWith(true);

    const retryButton = alert.querySelector("button")!;
    fireEvent.click(retryButton);

    const recovered = await screen.findByTestId("recovered-chunk");
    expect(recovered.textContent).toBe("Loaded OK");
    expect(attempts).toBe(2);
    expect(onErrorChange).toHaveBeenLastCalledWith(false);
    expect(consoleErrorSpy).toHaveBeenCalled();

    // Once loaded, calling reset() must NOT discard the resolved lazy wrapper.
    handle.reset();
    expect(attempts).toBe(2);
  });

  test("auto-clears rejected lazy promises and notifies onErrorChange(false) on unmount", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let attempts = 0;
    const handle = createRetryableLazy(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Transient offline error");
      }
      return {
        default: () => <div data-testid="remounted-ok">Recovered on remount</div>,
      };
    });
    const LazyComponent = handle.Component;
    const onErrorChange = vi.fn();

    function Harness({ visible }: { visible: boolean }) {
      if (!visible) {
        return null;
      }
      return (
        <LazyChunkErrorBoundary resetChunk={handle.reset} onErrorChange={onErrorChange}>
          <Suspense fallback={null}>
            <LazyComponent />
          </Suspense>
        </LazyChunkErrorBoundary>
      );
    }

    const { rerender } = render(<Harness visible />);
    await screen.findByRole("alert");
    expect(onErrorChange).toHaveBeenCalledWith(true);

    // Navigating away unmounts the errored boundary -> must clear parent error state.
    rerender(<Harness visible={false} />);
    expect(onErrorChange).toHaveBeenLastCalledWith(false);

    // Navigating back retries automatically without needing a manual reset().
    rerender(<Harness visible />);
    expect((await screen.findByTestId("remounted-ok")).textContent).toBe("Recovered on remount");
    expect(attempts).toBe(2);
  });

  test("renders a preloaded chunk synchronously without showing the Suspense fallback", async () => {
    const deferred = Promise.withResolvers<{ default: () => ReturnType<typeof createEl> }>();
    const createEl = () => <div data-testid="preloaded-chunk">Ready</div>;
    const handle = createRetryableLazy(() => deferred.promise);

    handle.preload();
    await act(async () => {
      deferred.resolve({ default: createEl });
      await deferred.promise;
    });

    const LazyComponent = handle.Component;
    render(
      <Suspense fallback={<div data-testid="preloaded-fallback">Loading</div>}>
        <LazyComponent />
      </Suspense>,
    );

    expect(screen.queryByTestId("preloaded-fallback")).toBeNull();
    expect(screen.getByTestId("preloaded-chunk").textContent).toBe("Ready");
  });

  test("LazyMountSentinel fires only after React.lazy unsuspends and commits child DOM", async () => {
    const events: string[] = [];
    const deferred = Promise.withResolvers<{ default: () => React.JSX.Element }>();
    const handle = createRetryableLazy(() => deferred.promise);
    const LazyChild = handle.Component;

    function Parent() {
      const [mounted, setMounted] = useState(false);
      useLayoutEffect(() => {
        const childPresent = Boolean(document.querySelector('[data-testid="lazy-child"]'));
        events.push(`parent:mounted=${mounted}:childInDom=${childPresent}`);
      }, [mounted]);

      return (
        <Suspense fallback={<div data-testid="fallback" />}>
          <LazyMountSentinel onMountChange={setMounted} />
          <LazyChild />
        </Suspense>
      );
    }

    render(<Parent />);
    expect(events).toEqual(["parent:mounted=false:childInDom=false"]);

    await act(async () => {
      deferred.resolve({
        default: () => <div data-testid="lazy-child">Ready</div>,
      });
      await deferred.promise;
    });

    await waitFor(() => {
      expect(events).toContain("parent:mounted=true:childInDom=true");
    });
    expect(events).not.toContain("parent:mounted=true:childInDom=false");
  });
});

describe("containsPotentialMathSyntax", () => {
  test("detects inline, block, LaTeX, and fenced math blocks while skipping plain prose", () => {
    expect(containsPotentialMathSyntax("Regular markdown with **bold** and `code`.")).toBe(false);
    expect(containsPotentialMathSyntax("```ts\nconst math = 42;\n```")).toBe(false);
    expect(containsPotentialMathSyntax("Euler identity $e^{i\\pi} + 1 = 0$")).toBe(true);
    expect(containsPotentialMathSyntax("Block math\n$$\nx^2 + y^2 = z^2\n$$")).toBe(true);
    expect(containsPotentialMathSyntax("Inline \\(a + b\\)")).toBe(true);
    expect(containsPotentialMathSyntax("Display \\[a + b\\]")).toBe(true);
    expect(containsPotentialMathSyntax("```math\nx^2 + y^2 = z^2\n```")).toBe(true);
    expect(containsPotentialMathSyntax("  ~~~MATH\n\\int_0^1 x dx\n~~~")).toBe(true);
  });
});

describe("Lazy dev preview demo hooks", () => {
  test("dynamically loads demo fixtures on start and cancels cleanly on stop", async () => {
    let latestLong!: ReturnType<typeof useLongConversationListDemo>;
    let latestApproval!: ReturnType<typeof useApprovalPreviewDemo>;
    let latestToolCard!: ReturnType<typeof useToolCardPreviewDemo>;
    let latestCompaction!: ReturnType<typeof useCompactionUiDemo>;

    function Harness() {
      latestLong = useLongConversationListDemo();
      latestApproval = useApprovalPreviewDemo();
      latestToolCard = useToolCardPreviewDemo();
      latestCompaction = useCompactionUiDemo();
      return null;
    }

    const { unmount } = render(<Harness />);
    expect(latestLong.active).toBe(false);
    expect(latestApproval.active).toBe(false);
    expect(latestToolCard.active).toBe(false);
    expect(latestCompaction.active).toBe(false);

    // Start then immediately stop before dynamic imports settle: must not activate.
    act(() => {
      latestApproval.start();
      latestApproval.stop();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latestApproval.active).toBe(false);
    expect(latestApproval.approvals).toEqual([]);

    // Start all demos and confirm fixtures resolve lazily.
    act(() => {
      latestLong.start();
      latestApproval.start();
      latestToolCard.start();
      latestCompaction.start();
    });

    await waitFor(() => {
      expect(latestLong.active).toBe(true);
      expect(latestLong.messages.length).toBeGreaterThan(0);
      expect(latestLong.stats).not.toBeNull();
      expect(latestApproval.active).toBe(true);
      expect(latestApproval.approvals.length).toBeGreaterThan(0);
      expect(latestToolCard.active).toBe(true);
      expect(latestToolCard.tools.length).toBeGreaterThan(0);
      expect(latestCompaction.active).toBe(true);
      expect(latestCompaction.messages.length).toBeGreaterThan(0);
    });

    act(() => {
      latestLong.stop();
      latestApproval.stop();
      latestToolCard.stop();
      latestCompaction.stop();
    });
    expect(latestCompaction.active).toBe(false);
    unmount();
  });
});
