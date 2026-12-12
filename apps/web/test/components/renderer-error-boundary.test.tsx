/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitForElementToBeRemoved } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { RendererErrorBoundary } from "@/components/renderer-error-boundary";
import { reportFatalRendererError } from "@/lib/renderer-error-reporting";

vi.mock("@/lib/renderer-error-reporting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/renderer-error-reporting")>()),
  reportFatalRendererError: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function BrokenComponent(): never {
  throw new Error("render exploded");
}

test("reports fatal production render errors with the component stack and keeps diagnostics visible", () => {
  vi.stubEnv("PROD", true);
  vi.spyOn(console, "error").mockImplementation(() => {});

  render(
    <RendererErrorBoundary>
      <BrokenComponent />
    </RendererErrorBoundary>,
  );

  expect(screen.getByRole("alert").textContent).toContain("render exploded");
  expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  expect(vi.mocked(reportFatalRendererError)).toHaveBeenCalledWith(
    expect.objectContaining({ message: "render exploded" }),
    expect.stringContaining("BrokenComponent"),
  );
});

const error = new TypeError("Render failed");
error.stack = `TypeError: Render failed
    at updateEffect (http://localhost:1420/node_modules/.vite/deps/react.js?v=abc:123:4)
    at useFocus (http://localhost:1420/src/hooks/useFocus.ts?t=123:13:2)
    at Pane (http://localhost:1420/src/components/pane.tsx:25:2)`;

function renderDevelopmentError() {
  vi.stubEnv("PROD", false);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  function Pane(): never {
    throw error;
  }

  return render(
    <RendererErrorBoundary>
      <Pane />
    </RendererErrorBoundary>,
  );
}

test("shows the first application frame and keeps the stack mounted through the closing animation", async () => {
  const { container } = renderDevelopmentError();
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("TypeError: Render failed");
  expect(alert.textContent).toContain("src/hooks/useFocus.ts:13:2");
  expect(alert.textContent).not.toContain("localhost");
  const toggle = screen.getByRole("button", { name: "Stack Trace", expanded: false });
  expect(container.querySelector("pre")).toBeNull();
  fireEvent.click(toggle);
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(panel?.querySelector("pre")?.textContent).toBe(error.stack);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel?.getAttribute("aria-hidden")).toBe("true");
  await waitForElementToBeRemoved(() => container.querySelector("pre"));
  expect(screen.getByRole("button", { name: "Reload" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(vi.mocked(reportFatalRendererError)).not.toHaveBeenCalled();
});

test("copies the entire stack without expanding it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const { container } = renderDevelopmentError();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith(error.stack);
  expect(container.querySelector("pre")).toBeNull();
});

test("exposes selectable diagnostics if clipboard access fails", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) },
  });
  const { container } = renderDevelopmentError();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByRole("button", { name: "Copy Failed" });
  expect(container.querySelector("pre")?.textContent).toBe(error.stack);
});
