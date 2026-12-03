import { createContext, useContext } from "react";

/**
 * Host-injected model display semantics. Desktop wires `@spiritagent/api/display-title`;
 * preview hosts can wire a lightweight formatter.
 */
export interface ModelPickerRuntime {
  resolveModelDisplayTitle(input: {
    modelId: string;
    catalogDisplayName?: string | null;
    preserveRawIdWithoutCatalogDisplayName?: boolean;
  }): string;
}

const ModelPickerRuntimeContext = createContext<ModelPickerRuntime | null>(null);

export const ModelPickerRuntimeProvider = ModelPickerRuntimeContext.Provider;

export function useModelPickerRuntime(): ModelPickerRuntime {
  const runtime = useContext(ModelPickerRuntimeContext);
  if (!runtime) {
    throw new Error(
      "ModelPickerRuntimeProvider is missing: the host must inject model semantics (see model-picker/runtime)",
    );
  }
  return runtime;
}
