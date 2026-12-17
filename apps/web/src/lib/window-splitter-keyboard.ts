export type WindowSplitterKeyOptions = {
  orientation: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  step: number;
  largeStep?: number;
  defaultValue: number;
  /** When true, ArrowLeft/ArrowUp increases value and ArrowRight/ArrowDown decreases value (e.g., right-docked panels). */
  invert?: boolean;
};

/** Returns null for keys outside the WAI-ARIA window splitter controls. */
export function computeWindowSplitterNextValue(
  key: string,
  shiftKey: boolean,
  options: WindowSplitterKeyOptions,
): number | null {
  const { orientation, value, min, max, step, defaultValue, invert = false } = options;
  const effectiveMax = Math.max(min, max);
  const clamp = (candidate: number): number => Math.min(effectiveMax, Math.max(min, candidate));
  const delta = shiftKey ? (options.largeStep ?? step * 3) : step;
  const sign = invert ? -1 : 1;

  if (orientation === "vertical") {
    if (key === "ArrowLeft") {
      return clamp(value - delta * sign);
    }
    if (key === "ArrowRight") {
      return clamp(value + delta * sign);
    }
  } else {
    if (key === "ArrowUp") {
      return clamp(value - delta * sign);
    }
    if (key === "ArrowDown") {
      return clamp(value + delta * sign);
    }
  }

  if (key === "Home") {
    return clamp(min);
  }
  if (key === "End") {
    return clamp(effectiveMax);
  }
  if (key === "Enter" && !shiftKey) {
    return clamp(defaultValue);
  }

  return null;
}
