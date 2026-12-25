// Only the unpackaged linked worktree starts its daemon through this entry.
import { configureProviderTokenDelegate } from "../../../packages/provider-host/dist/registry.js";
import { previewTokenDelegate } from "../../../extensions/providers/chatgpt/scripts/preview-delegate.mjs";

configureProviderTokenDelegate(previewTokenDelegate);
await import("../../../packages/server/dist/src/entry.js");
