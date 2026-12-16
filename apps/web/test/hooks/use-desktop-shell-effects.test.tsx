/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DesktopExtensionCssLayer } from "@spiritagent/api/types";
import { NATIVE_TRANSLUCENT_BACKDROP_ATTR } from "@spiritagent/ui/translucent-text-blend";
import { useDesktopShellEffects } from "@/hooks/useDesktopShellEffects";

function Harness({
  isElectronShell,
  darwinElectronChrome = false,
  useTranslucency,
  extensionCss,
}: {
  isElectronShell: boolean;
  darwinElectronChrome?: boolean;
  useTranslucency: boolean;
  extensionCss?: DesktopExtensionCssLayer[];
}) {
  useDesktopShellEffects({
    isElectronShell,
    darwinElectronChrome,
    useTranslucency,
    extensionCss,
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
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: undefined,
  });
  document.documentElement.className = "";
  document.documentElement.style.backgroundColor = "";
  document.body.style.backgroundColor = "";
  for (const node of document.head.querySelectorAll('style[data-spirit-extension-css="true"]')) {
    node.remove();
  }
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

  it("cleans up shell classes on unmount", () => {
    act(() => {
      root.render(<Harness isElectronShell darwinElectronChrome useTranslucency />);
    });

    expect(document.documentElement.classList.contains("spirit-desktop-native")).toBe(true);
    expect(document.documentElement.classList.contains("spirit-desktop-darwin")).toBe(true);
    expect(document.documentElement.classList.contains("spirit-desktop-translucency")).toBe(true);

    act(() => {
      root.unmount();
    });

    expect(document.documentElement.classList.contains("spirit-desktop-native")).toBe(false);
    expect(document.documentElement.classList.contains("spirit-desktop-darwin")).toBe(false);
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      false,
    );
    expect(document.documentElement.classList.contains("spirit-desktop-translucency")).toBe(false);
  });
});

describe("useDesktopShellEffects macOS fullscreen race and cleanup", () => {
  it("ignores stale getWindowFullScreen result when a live subscription event arrived first", async () => {
    let resolveInitial: ((fullScreen: boolean) => void) | null = null;
    let liveListener: ((fullScreen: boolean) => void) | null = null;
    const unsubscribe = vi.fn(() => {
      liveListener = null;
    });

    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: {
        platform: "darwin",
        readOsPrefersDark: () => false,
        syncWindowFrame: vi.fn().mockResolvedValue(false),
        getWindowFullScreen: vi.fn(
          () =>
            new Promise<boolean>((resolve) => {
              resolveInitial = resolve;
            }),
        ),
        subscribeWindowFullScreen: vi.fn((cb: (fullScreen: boolean) => void) => {
          liveListener = cb;
          return unsubscribe;
        }),
      },
    });

    act(() => {
      root.render(<Harness isElectronShell darwinElectronChrome useTranslucency={false} />);
    });

    // Live event arrives first: window enters fullscreen, then exits fullscreen.
    act(() => {
      liveListener?.(true);
    });
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      true,
    );

    act(() => {
      liveListener?.(false);
    });
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      false,
    );

    // Stale initial query resolves with true — must NOT overwrite the newer live state.
    await act(async () => {
      resolveInitial?.(true);
      await Promise.resolve();
    });
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      false,
    );
  });

  it("ignores stale getWindowFullScreen resolution after darwinElectronChrome disables or unmounts", async () => {
    const pendingResolvers: Array<(fullScreen: boolean) => void> = [];
    const unsubscribe = vi.fn();

    Object.defineProperty(window, "spiritDesktop", {
      configurable: true,
      writable: true,
      value: {
        platform: "darwin",
        readOsPrefersDark: () => false,
        syncWindowFrame: vi.fn().mockResolvedValue(false),
        getWindowFullScreen: vi.fn(
          () =>
            new Promise<boolean>((resolve) => {
              pendingResolvers.push(resolve);
            }),
        ),
        subscribeWindowFullScreen: vi.fn(() => unsubscribe),
      },
    });

    act(() => {
      root.render(<Harness isElectronShell darwinElectronChrome useTranslucency={false} />);
    });

    // Disable darwin chrome before initial query resolves.
    act(() => {
      root.render(<Harness isElectronShell darwinElectronChrome={false} useTranslucency={false} />);
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingResolvers.shift()?.(true);
      await Promise.resolve();
    });
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      false,
    );

    // Re-enable, then unmount before initial query resolves.
    act(() => {
      root.render(<Harness isElectronShell darwinElectronChrome useTranslucency={false} />);
    });
    act(() => {
      root.unmount();
    });
    expect(unsubscribe).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingResolvers.shift()?.(true);
      await Promise.resolve();
    });
    expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
      false,
    );
  });

  it("swallows getWindowFullScreen rejections without unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      Object.defineProperty(window, "spiritDesktop", {
        configurable: true,
        writable: true,
        value: {
          platform: "darwin",
          readOsPrefersDark: () => false,
          syncWindowFrame: vi.fn().mockResolvedValue(false),
          getWindowFullScreen: vi.fn().mockRejectedValue(new Error("ipc unavailable")),
          subscribeWindowFullScreen: vi.fn(() => () => {}),
        },
      });

      await act(async () => {
        root.render(<Harness isElectronShell darwinElectronChrome useTranslucency={false} />);
        await Promise.resolve();
      });

      expect(unhandled).not.toHaveBeenCalled();
      expect(document.documentElement.classList.contains("spirit-desktop-darwin-fullscreen")).toBe(
        false,
      );
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("useDesktopShellEffects extension CSS stability", () => {
  it("preserves existing style nodes across new array references with identical layer content", () => {
    const firstLayers: DesktopExtensionCssLayer[] = [
      {
        extensionId: "ext-theme",
        extensionName: "Theme Extension",
        sourcePath: "theme.css",
        cssText: ":root { --ext-token: 1px; }",
      },
    ];

    act(() => {
      root.render(
        <Harness isElectronShell={false} useTranslucency={false} extensionCss={firstLayers} />,
      );
    });

    const initialNodes = Array.from(
      document.head.querySelectorAll<HTMLStyleElement>('style[data-spirit-extension-css="true"]'),
    );
    expect(initialNodes).toHaveLength(1);
    const initialStyleNode = initialNodes[0];

    // New array + new object references with identical CSS content.
    const clonedLayers: DesktopExtensionCssLayer[] = [
      {
        extensionId: "ext-theme",
        extensionName: "Theme Extension",
        sourcePath: "theme.css",
        cssText: ":root { --ext-token: 1px; }",
      },
    ];
    act(() => {
      root.render(
        <Harness isElectronShell={false} useTranslucency={false} extensionCss={clonedLayers} />,
      );
    });

    const nodesAfterClone = Array.from(
      document.head.querySelectorAll<HTMLStyleElement>('style[data-spirit-extension-css="true"]'),
    );
    expect(nodesAfterClone).toHaveLength(1);
    expect(nodesAfterClone[0]).toBe(initialStyleNode);

    // Changing CSS content replaces the style node cleanly.
    const updatedLayers: DesktopExtensionCssLayer[] = [
      {
        extensionId: "ext-theme",
        extensionName: "Theme Extension",
        sourcePath: "theme.css",
        cssText: ":root { --ext-token: 2px; }",
      },
    ];
    act(() => {
      root.render(
        <Harness isElectronShell={false} useTranslucency={false} extensionCss={updatedLayers} />,
      );
    });

    const nodesAfterUpdate = Array.from(
      document.head.querySelectorAll<HTMLStyleElement>('style[data-spirit-extension-css="true"]'),
    );
    expect(nodesAfterUpdate).toHaveLength(1);
    expect(nodesAfterUpdate[0]?.textContent).toBe(":root { --ext-token: 2px; }");
    expect(initialStyleNode?.isConnected).toBe(false);
  });
});
