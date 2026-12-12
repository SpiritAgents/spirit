import type { DesktopSnapshot, SwitchPaneModelRequest } from "@spiritagent/api/types";
import type { SessionBundle } from "./session-bundle.js";
import type { SessionSplitHostContext } from "./session-split.js";
import { freezePaneActiveModelIfNeeded } from "./active-model-sync.js";
import { findProviderEntry } from "@spiritagent/config";

export interface PaneModelHostContext extends SessionSplitHostContext {
  adoptActiveModelForForeground(modelRef: import("@spiritagent/api/types").ModelRef): Promise<void>;
  refreshRuntimeForBundle(bundle: SessionBundle): Promise<void>;
  invalidatePaneSessionSliceCache(sessionId: string): void;
  invalidateAllPaneSessionSliceCache(): void;
  persistCurrentSessionIfNeeded(): Promise<void>;
  assertModelAvailable?(modelRef: import("@spiritagent/api/types").ModelRef): Promise<void>;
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

    const modelRef = request.modelRef;
    if (!modelRef.providerId.trim() || !modelRef.name.trim()) {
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
    if (ctx.assertModelAvailable) {
      await ctx.assertModelAvailable(modelRef);
    }

    const isForeground = registry.getActive() === bundle;
    if (ctx.visiblePaneSessionIds().length > 1) {
      const previous = registry.getActive();
      if (previous && previous !== bundle) {
        freezePaneActiveModelIfNeeded(previous, state);
      }
      freezePaneActiveModelIfNeeded(bundle, state);
    }
    bundle.activeModel = modelRef;

    if (isForeground) {
      await ctx.adoptActiveModelForForeground(modelRef);
    } else if (bundle.runtime && !bundle.runtime.isBusy()) {
      await ctx.refreshRuntimeForBundle(bundle);
      await ctx.persistCurrentSessionIfNeeded();
    }

    ctx.invalidatePaneSessionSliceCache(sessionId);
    if (!isForeground) {
      ctx.invalidateAllPaneSessionSliceCache();
    }

    return ctx.buildSnapshot();
  });
}
