import {
  RequestError,
  type SessionConfigOption,
  type SetSessionConfigOptionRequest,
} from "@agentclientprotocol/sdk";
import type { SessionModelOptions, SessionModelSelection } from "@spiritagent/server";

function defaultModeId(values: readonly string[]): string {
  let id = "_default";
  while (values.includes(id)) id = "_" + id;
  return id;
}

function label(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Model IDs are opaque, provider-qualified catalog keys. The same model name may appear on several plans. */
export function configOptions(state: SessionModelOptions): SessionConfigOption[] {
  const { currentModel, models, effort, mode } = state;
  if (!currentModel) return [];
  const options: SessionConfigOption[] = [];
  const available = models.map((model) => ({
    value: model.id,
    name: model.name + " · " + model.provider,
  }));
  if (!available.some((item) => item.value === currentModel)) {
    // A live thread can outlast a catalog entry. Never display a different provider as selected.
    available.unshift({ value: currentModel, name: currentModel });
  }
  options.push({
    type: "select",
    id: "model",
    category: "model",
    name: "Model",
    currentValue: currentModel,
    options: available,
  });
  if (effort?.values.length) {
    const values = [...new Set(["default", ...effort.values])];
    options.push({
      type: "select",
      id: "effort",
      category: "thought_level",
      name: "Effort",
      currentValue: effort.current ?? "default",
      options: values.map((value) => ({ value, name: label(value) })),
    });
  }
  if (mode?.values.length) {
    const reset = defaultModeId(mode.values);
    options.push({
      type: "select",
      id: "mode",
      category: "mode",
      name: "Mode",
      currentValue: mode.current ?? reset,
      options: [
        { value: reset, name: "Use Provider Settings" },
        ...mode.values.map((value) => ({ value, name: label(value) })),
      ],
    });
  }
  return options;
}

export function modelSelection(
  state: SessionModelOptions,
  { configId, value }: SetSessionConfigOptionRequest,
): SessionModelSelection {
  const model = state.currentModel;
  if (model && typeof value === "string") {
    if (configId === "model" && state.models.some((item) => item.id === value))
      return { model: value };
    if (configId === "effort" && state.effort?.values.length) {
      const effort =
        value === "default" ? "default" : state.effort.values.find((item) => item === value);
      if (effort) return { model, effort };
    }
    if (configId === "mode" && state.mode?.values.length) {
      if (value === defaultModeId(state.mode.values)) return { model, mode: null };
      if (state.mode.values.includes(value)) return { model, mode: value };
    }
  }
  throw RequestError.invalidParams(
    { configId },
    "Unknown or unsupported session configuration option.",
  );
}
