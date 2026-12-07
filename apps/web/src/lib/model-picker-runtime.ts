import { resolveModelDisplayTitle } from "@spiritagent/api/display-title";
import type { ModelPickerRuntime } from "@spiritagent/ui/model-picker";

/** Desktop's model-display runtime injected into @spiritagent/ui. */
export const desktopModelPickerRuntime: ModelPickerRuntime = {
  resolveModelDisplayTitle,
};
