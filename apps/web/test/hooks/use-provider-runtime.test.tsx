/** @vitest-environment jsdom */

import "../components/setup";

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useProviderRuntime } from "@/hooks/desktop-runtime/use-provider-runtime";
import type { HostApi } from "@/host-api";
import type {
  DesktopSnapshot,
  ProviderModelsUpdatePreferencesRequest,
  ProviderModelsUpdatePreferencesResponse,
} from "@spiritagent/api/types";

function createSnapshot(providerRevision = 0): DesktopSnapshot {
  return {
    extensionsList: [],
    config: {
      providers: [],
      models: [],
      activeModel: { providerId: "alpha", name: "model-1" },
      activeApiKeyConfigured: true,
      providerRevision,
      agentMode: "agent",
    },
  } as unknown as DesktopSnapshot;
}

describe("useProviderRuntime field-level model knob patches", () => {
  it("sends disjoint field-level patches for rapid concurrent edits and null for clears", async () => {
    const sentRequests: ProviderModelsUpdatePreferencesRequest[] = [];
    const resolvers: Array<() => void> = [];

    const api = {
      providerListCatalog: vi.fn().mockResolvedValue({ items: [] }),
      providerListInstances: vi.fn().mockResolvedValue({
        instances: [
          {
            id: "alpha",
            extensionId: "test/alpha",
            provider: "alpha",
            enabled: true,
            status: "ready",
            configErrors: [],
            models: [
              {
                name: "model-1",
                inCatalog: true,
                isManual: false,
                preferences: {
                  effort: "low",
                  serviceTier: "flex",
                  thinkingEnabled: true,
                  mode: "standard",
                },
                profile: undefined,
                profileSource: "unknown",
              },
            ],
          },
        ],
      }),
      providerModelsUpdatePreferences: vi.fn(
        (request: ProviderModelsUpdatePreferencesRequest) =>
          new Promise<ProviderModelsUpdatePreferencesResponse>((resolve) => {
            sentRequests.push(request);
            resolvers.push(() =>
              resolve({
                instance: {
                  id: "alpha",
                  extensionId: "test/alpha",
                  provider: "alpha",
                  enabled: true,
                  config: {},
                },
                modelName: "model-1",
              }),
            );
          }),
      ),
      poll: vi.fn().mockResolvedValue(createSnapshot()),
    } as unknown as HostApi;

    const { result } = renderHook(() =>
      useProviderRuntime({
        api,
        snapshot: createSnapshot(),
        applySnapshot: vi.fn(),
        setBusyAction: vi.fn(),
        setRuntimeError: vi.fn(),
      }),
    );

    const modelRef = { providerId: "alpha", name: "model-1" };

    let tierPromise!: Promise<boolean>;
    let effortPromise!: Promise<boolean>;
    act(() => {
      // Trigger two edits back-to-back before the first resolves
      tierPromise = result.current.setModelServiceTier(modelRef, "priority");
      effortPromise = result.current.setModelEffort(modelRef, "high");
    });

    expect(sentRequests).toEqual([
      {
        instanceId: "alpha",
        modelName: "model-1",
        patch: { serviceTier: "priority" },
      },
      {
        instanceId: "alpha",
        modelName: "model-1",
        patch: { effort: "high" },
      },
    ]);

    await act(async () => {
      resolvers[0]?.();
      resolvers[1]?.();
      expect(await tierPromise).toBe(true);
      expect(await effortPromise).toBe(true);
    });

    // Clearing knobs sends explicit null for only the targeted field
    sentRequests.length = 0;
    resolvers.length = 0;

    let clearEffort!: Promise<boolean>;
    let clearTier!: Promise<boolean>;
    let clearMode!: Promise<boolean>;
    let clearThinking!: Promise<boolean>;
    act(() => {
      clearEffort = result.current.setModelEffort(modelRef, "default");
      clearTier = result.current.setModelServiceTier(modelRef, undefined);
      clearMode = result.current.setModelMode(modelRef, undefined);
      clearThinking = result.current.setModelThinkingEnabled(modelRef, undefined);
    });

    expect(sentRequests).toEqual([
      { instanceId: "alpha", modelName: "model-1", patch: { effort: null } },
      { instanceId: "alpha", modelName: "model-1", patch: { serviceTier: null } },
      { instanceId: "alpha", modelName: "model-1", patch: { mode: null } },
      { instanceId: "alpha", modelName: "model-1", patch: { thinkingEnabled: null } },
    ]);

    await act(async () => {
      for (const resolve of resolvers) {
        resolve();
      }
      expect(await Promise.all([clearEffort, clearTier, clearMode, clearThinking])).toEqual([
        true,
        true,
        true,
        true,
      ]);
    });
  });

  it("drops stale out-of-order host.poll() responses during concurrent knob updates", async () => {
    const appliedSnapshots: DesktopSnapshot[] = [];
    const pollResolvers: Array<(snap: DesktopSnapshot) => void> = [];

    const api = {
      providerListCatalog: vi.fn().mockResolvedValue({ items: [] }),
      providerListInstances: vi.fn().mockResolvedValue({ instances: [] }),
      providerModelsUpdatePreferences: vi.fn().mockResolvedValue({
        instance: {
          id: "alpha",
          extensionId: "test/alpha",
          provider: "alpha",
          enabled: true,
          config: {},
        },
        modelName: "model-1",
      }),
      poll: vi.fn(
        () =>
          new Promise<DesktopSnapshot>((resolve) => {
            pollResolvers.push(resolve);
          }),
      ),
    } as unknown as HostApi;

    const { result } = renderHook(() =>
      useProviderRuntime({
        api,
        snapshot: createSnapshot(),
        applySnapshot: (snap) => {
          appliedSnapshots.push(snap);
        },
        setBusyAction: vi.fn(),
        setRuntimeError: vi.fn(),
      }),
    );

    const modelRef = { providerId: "alpha", name: "model-1" };
    let firstEdit!: Promise<boolean>;
    let secondEdit!: Promise<boolean>;

    await act(async () => {
      firstEdit = result.current.setModelServiceTier(modelRef, "priority");
      await vi.waitFor(() => {
        expect(pollResolvers.length).toBe(1);
      });
      secondEdit = result.current.setModelEffort(modelRef, "high");
      await vi.waitFor(() => {
        expect(pollResolvers.length).toBe(2);
      });
    });

    const staleSnap = { ...createSnapshot(), uiLocale: "stale" } as unknown as DesktopSnapshot;
    const latestSnap = { ...createSnapshot(), uiLocale: "latest" } as unknown as DesktopSnapshot;

    await act(async () => {
      // Newer poll resolves first, older poll resolves second
      pollResolvers[1]?.(latestSnap);
      await secondEdit;
      pollResolvers[0]?.(staleSnap);
      await firstEdit;
    });

    expect(appliedSnapshots).toEqual([latestSnap]);
  });

  it("refreshes provider instances when snapshot.config.providerRevision increments", async () => {
    const providerListInstances = vi.fn().mockResolvedValue({ instances: [] });
    const api = {
      providerListCatalog: vi.fn().mockResolvedValue({ items: [] }),
      providerListInstances,
      poll: vi.fn().mockResolvedValue(createSnapshot(1)),
    } as unknown as HostApi;

    const { rerender } = renderHook(
      ({ revision }: { revision: number }) =>
        useProviderRuntime({
          api,
          snapshot: createSnapshot(revision),
          applySnapshot: vi.fn(),
          setBusyAction: vi.fn(),
          setRuntimeError: vi.fn(),
        }),
      { initialProps: { revision: 1 } },
    );

    await vi.waitFor(() => expect(providerListInstances).toHaveBeenCalledTimes(1));

    rerender({ revision: 2 });
    await vi.waitFor(() => expect(providerListInstances).toHaveBeenCalledTimes(2));
  });
});
