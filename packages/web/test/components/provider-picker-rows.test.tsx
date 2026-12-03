/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof globalThis.IntersectionObserver === "undefined") {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
}

import "./setup";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import { ProviderFeaturedSection } from "@/components/settings/models/provider-featured-section";
import {
  ProviderPickerRowButton,
  type ProviderPickerRow,
} from "@/components/settings/models/provider-picker-rows";
import type { SettingsFormState } from "@/components/settings/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProviderContributionSummaryDto, ProviderInspectedInstanceDto } from "@/types";
import { emptyModelRef } from "@spiritagent/ui/model-picker";

const SAMPLE_SVG_DATA_URL =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiLz48L3N2Zz4=";

function catalogEntry(
  overrides: Partial<ProviderContributionSummaryDto> & { providerId: string; displayName: string },
): ProviderContributionSummaryDto {
  return {
    extensionId: `builtin/${overrides.providerId}`,
    featured: false,
    connectForm: { fields: [] },
    models: { catalog: true, manual: false },
    ...overrides,
  };
}

function pickerRow(
  overrides: Partial<ProviderPickerRow> & { id: string; label: string },
): ProviderPickerRow {
  const contribution =
    overrides.contribution ??
    catalogEntry({
      providerId: overrides.id,
      displayName: overrides.label,
      featured: overrides.featured ?? false,
      ...(overrides.iconDataUrl ? { iconDataUrl: overrides.iconDataUrl } : {}),
      ...(overrides.iconMonochrome ? { iconMonochrome: overrides.iconMonochrome } : {}),
    });
  return {
    ...overrides,
    contribution,
  };
}

function basePanelProps(
  overrides: {
    providerCatalog?: ProviderContributionSummaryDto[];
    providerInstances?: ProviderInspectedInstanceDto[];
    snapshot?: unknown;
  } = {},
) {
  return {
    settings: { activeModel: emptyModelRef() } as SettingsFormState,
    snapshot: (overrides.snapshot ?? null) as never,
    providerCatalog: overrides.providerCatalog ?? [],
    providerInstances: overrides.providerInstances ?? [],
    modelsBusy: false,
    modelsPreviewBusy: false,
    onSavePatch: vi.fn(),
    onProviderConnect: vi.fn().mockResolvedValue({ instance: { id: "inst-1" } }),
    onProviderDisconnect: vi.fn().mockResolvedValue({ ok: true }),
    onProviderModelsRefresh: vi.fn().mockResolvedValue({ models: [], refreshedAtUnixMs: 0 }),
    onProviderModelsAdd: vi.fn().mockResolvedValue({ added: [] }),
    onProviderAuthBegin: vi.fn(),
    onProviderAuthPoll: vi.fn(),
    onProviderAuthCancel: vi.fn().mockResolvedValue({ ok: true }),
    onRemoveModel: vi.fn(),
  };
}

test("provider picker rows render SVG data URLs, monochrome masks, and sparkle fallback", () => {
  const { container } = render(
    <>
      <ProviderPickerRowButton
        row={pickerRow({ id: "provider-fallback", label: "Provider Fallback" })}
        onSelect={vi.fn()}
      />
      <ProviderPickerRowButton
        row={pickerRow({
          id: "provider-color",
          label: "Provider Color",
          iconDataUrl: SAMPLE_SVG_DATA_URL,
        })}
        onSelect={vi.fn()}
      />
      <ProviderPickerRowButton
        row={pickerRow({
          id: "provider-mono",
          label: "Provider Mono",
          iconDataUrl: SAMPLE_SVG_DATA_URL,
          iconMonochrome: true,
        })}
        onSelect={vi.fn()}
      />
    </>,
  );

  // Fallback uses Sparkles
  const sparkles = container.querySelectorAll("button svg.lucide-sparkles");
  expect(sparkles).toHaveLength(1);
  expect(sparkles[0]?.getAttribute("class")).toContain("size-4");
  expect(sparkles[0]?.getAttribute("class")).toContain("shrink-0");

  // Color SVG uses <img>
  const img = container.querySelector("button img");
  expect(img?.getAttribute("src")).toBe(SAMPLE_SVG_DATA_URL);

  // Monochrome SVG uses CSS mask-image with currentcolor
  const monoMask = container.querySelector<HTMLElement>('button span[style*="mask-image"]');
  expect(monoMask).not.toBeNull();
  expect(monoMask?.style.backgroundColor).toBe("currentcolor");
});

test("provider picker keeps a selection-specific accessible name", () => {
  render(<ModelsSettingsPanel {...basePanelProps()} />);

  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));
  expect(screen.getByRole("dialog", { name: "Select Provider" })).toBeTruthy();
  expect(
    screen.getByText("Connect Provider", { selector: "[data-slot=dialog-title]" }),
  ).toBeTruthy();
});

test("provider picker shows one featured heading immediately when opened", () => {
  render(
    <ModelsSettingsPanel
      {...basePanelProps({
        providerCatalog: [
          catalogEntry({ providerId: "alpha", displayName: "Alpha Provider", featured: true }),
          catalogEntry({ providerId: "beta", displayName: "Beta Provider" }),
        ],
      })}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));
  const dialog = screen.getByRole("dialog", { name: "Select Provider" });
  expect(within(dialog).getAllByRole("heading", { name: "Featured" })).toHaveLength(1);
});

test("featured heading stays in the scroll content and pin state only drives the rows fade", () => {
  type ObserverProbe = {
    callback: IntersectionObserverCallback;
    elements: Set<Element>;
  };
  const observers: ObserverProbe[] = [];
  const OriginalIntersectionObserver = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    private readonly probe: ObserverProbe;

    constructor(callback: IntersectionObserverCallback) {
      this.probe = { callback, elements: new Set() };
      observers.push(this.probe);
    }

    observe(element: Element) {
      this.probe.elements.add(element);
    }

    unobserve(element: Element) {
      this.probe.elements.delete(element);
    }

    disconnect() {}
  } as never;

  const emit = (element: Element, isIntersecting: boolean) => {
    const observer = observers.find((probe) => probe.elements.has(element));
    expect(observer).toBeDefined();
    act(() => {
      observer?.callback([{ isIntersecting } as IntersectionObserverEntry], undefined as never);
    });
  };

  try {
    const { container } = render(
      <ProviderFeaturedSection
        label="Featured"
        rows={[pickerRow({ id: "alpha", label: "Alpha Provider", featured: true })]}
        onSelect={vi.fn()}
      >
        <ProviderPickerRowButton
          row={pickerRow({ id: "beta", label: "Beta Provider" })}
          onSelect={vi.fn()}
        />
      </ProviderFeaturedSection>,
    );
    const heading = screen.getByRole("heading", { name: "Featured" });
    const section = heading.closest("section");
    const sentinel = heading.previousElementSibling;
    const rowsClip = container.querySelector<HTMLElement>(".spirit-dock-clip");
    const scrollArea = container.querySelector<HTMLElement>('[data-slot="scroll-area"]');
    expect(section).not.toBeNull();
    expect(sentinel).not.toBeNull();
    expect(heading.closest("[data-radix-scroll-area-viewport]")).not.toBeNull();
    expect(heading.nextElementSibling).toBe(rowsClip);
    expect(
      within(rowsClip as HTMLElement).getByRole("button", { name: "Alpha Provider" }),
    ).toBeTruthy();
    expect(rowsClip?.contains(screen.getByRole("button", { name: "Beta Provider" }))).toBe(false);

    const fadeAlpha = () => rowsClip?.style.getPropertyValue("--list-mask-top-alpha");
    const geometry = () => ({
      headingParent: heading.parentElement,
      heading: heading.className,
      section: section?.className,
      list: section?.parentElement?.className,
      rowsClip: rowsClip?.className,
      scrollAreaClip: scrollArea?.style.clipPath,
    });
    const initialGeometry = geometry();
    expect(initialGeometry.headingParent).toBe(section);
    expect(initialGeometry.scrollAreaClip).toBe("");
    expect(fadeAlpha()).toBe("1");

    emit(sentinel as Element, false);
    expect(fadeAlpha()).toBe("0");
    expect(geometry()).toEqual(initialGeometry);
    expect(screen.getAllByRole("heading", { name: "Featured" })).toEqual([heading]);

    emit(sentinel as Element, true);
    expect(fadeAlpha()).toBe("1");
    expect(geometry()).toEqual(initialGeometry);
  } finally {
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
  }
});

test("settings keeps a connected provider visible when its catalog is empty", () => {
  render(
    <ModelsSettingsPanel
      {...basePanelProps({
        providerCatalog: [catalogEntry({ providerId: "beta", displayName: "Beta Provider" })],
        providerInstances: [
          {
            id: "beta",
            extensionId: "builtin/beta",
            provider: "beta",
            label: "Beta Provider",
            status: "ready",
            models: [],
          } as ProviderInspectedInstanceDto,
        ],
        snapshot: {
          config: {
            providers: [{ id: "beta", apiBase: "https://beta.example/v1", models: [] }],
            models: [],
            activeModel: emptyModelRef(),
            modelCatalogHints: [],
          },
        },
      })}
    />,
  );

  expect(screen.getByText("Beta Provider")).toBeTruthy();
  expect(screen.queryByText("0 models")).toBeNull();
  const disconnectButton = screen.getByRole("button", { name: "Disconnect" });
  expect(disconnectButton.getAttribute("data-variant")).toBe("secondary");
  fireEvent.click(disconnectButton);
  const dialog = screen.getByRole("alertdialog", { name: 'Disconnect "Beta Provider"?' });
  expect(
    within(dialog).getByText("Its models, configuration, and key will be removed from Spirit."),
  ).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Disconnect" })).toBeTruthy();
  expect(screen.queryByText("No saved models yet")).toBeNull();
});

test("settings surfaces unavailable provider recovery hints and delisted or unknown model badges", () => {
  render(
    <TooltipProvider>
      <ModelsSettingsPanel
        {...basePanelProps({
          providerCatalog: [catalogEntry({ providerId: "delta", displayName: "Delta Cloud" })],
          providerInstances: [
            {
              id: "gamma-1",
              extensionId: "community/gamma",
              provider: "gamma",
              label: "Gamma Cloud",
              status: "unavailable",
              unavailableReason: "extension-disabled",
              models: [],
            } as ProviderInspectedInstanceDto,
            {
              id: "delta-1",
              extensionId: "builtin/delta",
              provider: "delta",
              label: "Delta Cloud",
              status: "ready",
              models: [
                {
                  name: "legacy-model",
                  profileSource: "catalog",
                  profile: { name: "legacy-model", capabilities: ["languageModel"] },
                  delisted: true,
                  selection: {},
                },
                {
                  name: "mystery-model",
                  profileSource: "unknown",
                  delisted: false,
                  selection: {},
                },
              ],
            } as ProviderInspectedInstanceDto,
          ],
          snapshot: {
            config: {
              providers: [],
              models: [],
              activeModel: emptyModelRef(),
              modelCatalogHints: [],
            },
          },
        })}
      />
    </TooltipProvider>,
  );

  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(
    screen.getByText(
      "The provider extension is disabled. Enable it in Extensions to restore this connection.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Delisted")).toBeTruthy();
  expect(screen.getByText("Unknown Capabilities")).toBeTruthy();
});
