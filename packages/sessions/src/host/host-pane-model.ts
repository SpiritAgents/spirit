import type { DesktopSnapshot, ModelRef, SwitchPaneModelRequest } from "@spiritagent/api/types";
import { saveDefaultModel } from "./storage.js";
import type { SessionBundle } from "./session-bundle.js";
import type { SessionSplitHostContext } from "./session-split.js";
import { freezePaneActiveModelIfNeeded } from "./active-model-sync.js";
import { findProviderEntry } from "@spiritagent/config";

export interface PaneModelHostContext extends SessionSplitHostContext {
  selectPaneModel(bundle: SessionBundle, modelRef: ModelRef): Promise<void>;
  invalidatePaneSessionSliceCache(sessionId: string): void;
  invalidateAllPaneSessionSliceCache(): void;
  assertModelAvailable(modelRef: ModelRef): Promise<void>;
}

export async function switchPaneModelCommand(
  ctx: PaneModelHostContext,
  request: SwitchPaneModelRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized(undefined, { fastPath: true });

    const sessionId = request.sessionId.trim();
    if (!sessionId) {
      throw new Error("Split pane session ID is required.");
    }

    const modelRef = {
      providerId: request.modelRef.providerId.trim(),
      name: request.modelRef.name.trim(),
    };
    if (!modelRef.providerId || !modelRef.name) {
      throw new Error("Model ref is required.");
    }

    const registry = ctx.sessionRegistry();
    const bundle = registry.get(sessionId);
    if (!bundle) {
      throw new Error("Session not found.");
    }

    const state = ctx.requireState();
    if (!findProviderEntry(state.config.providers, modelRef.providerId)) {
      throw new Error(`Model not found: ${modelRef.providerId}::${modelRef.name}`);
    }
    await ctx.assertModelAvailable(modelRef);

    const isForeground = registry.getActive() === bundle;
    if (ctx.visiblePaneSessionIds().length > 1) {
      const previous = registry.getActive();
      if (previous && previous !== bundle) {
        freezePaneActiveModelIfNeeded(previous, state);
      }
    }

    // A remote viewer can select a model before the stored thread has a runtime.
    // Commit the default only after the daemon has accepted the pane selection.
    await ctx.selectPaneModel(bundle, modelRef);
    if (isForeground) await saveDefaultModel(modelRef);

    ctx.invalidatePaneSessionSliceCache(sessionId);
    if (!isForeground) {
      ctx.invalidateAllPaneSessionSliceCache();
      // A standalone Web viewer may open a thread before it joins a split layout.
      if (!ctx.visiblePaneSessionIds().includes(sessionId)) {
        return ctx.buildSnapshotProjectedForBundle(bundle);
      }
    }

    return ctx.buildSnapshot();
  });
}
