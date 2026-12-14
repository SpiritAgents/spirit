/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NATIVE_TRANSLUCENT_BACKDROP_ATTR } from "@spiritagent/ui/translucent-text-blend";
import { useDesktopShellEffects } from "@/hooks/useDesktopShellEffects";

function Harness({
  isElectronShell,
  useTranslucency,
}: {
  isElectronShell: boolean;
  useTranslucency: boolean;
}) {
  useDesktopShellEffects({
    isElectronShell,
    darwinElectronChrome: false,
    useTranslucency,
    extensionCss: undefined,
  });

  return (
    <div>
      <div data-testid="sidebar" style={{ backgroundColor: "rgba(0, 0, 0, 0.45)" }}>
        <span data-testid="sidebar-label" className="text-chrome-secondary-label">
          Recent
        </span>
      </div>
      <div data-testid="dialog" style={{ backgroundColor: "rgb(0, 0, 0)" }}>
        <span data-testid="dialog-label" className="text-muted-foreground">
          Description
        </span>
      </div>
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-color-scheme: dark"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  document.documentElement.className = "dark";
  document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
  document.body.style.backgroundColor = "rgba(0, 0, 0, 0)";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.documentElement.className = "";
  document.documentElement.style.backgroundColor = "";
  document.body.style.backgroundColor = "";
  vi.restoreAllMocks();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("useDesktopShellEffects native translucent backdrop detection", () => {
  it("classifies translucent vs opaque surfaces in Desktop native translucency and clears when off", () => {
    act(() => {
      root.render(<Harness isElectronShell useTranslucency />);
    });

    const sidebarLabel = container.querySelector('[data-testid="sidebar-label"]')!;
    const dialogLabel = container.querySelector('[data-testid="dialog-label"]')!;

    expect(document.documentElement.classList.contains("spirit-desktop-native")).toBe(true);
    expect(document.documentElement.classList.contains("spirit-desktop-translucency")).toBe(true);
    expect(sidebarLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("true");
    expect(dialogLabel.getAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe("false");

    // Disabling translucency tears down detection and removes attributes
    act(() => {
      root.render(<Harness isElectronShell useTranslucency={false} />);
    });

    expect(document.documentElement.classList.contains("spirit-desktop-translucency")).toBe(false);
    expect(sidebarLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(dialogLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
  });

  it("does not run Desktop native backdrop detection on Web Host", () => {
    act(() => {
      root.render(<Harness isElectronShell={false} useTranslucency />);
    });

    const sidebarLabel = container.querySelector('[data-testid="sidebar-label"]')!;
    const dialogLabel = container.querySelector('[data-testid="dialog-label"]')!;

    expect(document.documentElement.classList.contains("spirit-desktop-native")).toBe(false);
    expect(sidebarLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
    expect(dialogLabel.hasAttribute(NATIVE_TRANSLUCENT_BACKDROP_ATTR)).toBe(false);
  });
});
