import type { ModelPickerRuntime } from "@spiritagent/ui/model-picker";

/** Lightweight model display-title formatter for marketing preview components. */
export const previewModelPickerRuntime: ModelPickerRuntime = {
  resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) =>
    catalogDisplayName?.trim() || modelId,
};
