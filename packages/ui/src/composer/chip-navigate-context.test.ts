import { describe, expect, it } from "vitest";

// Evaluate leaf -> shell -> context -> barrel in static ESM order to guard against import cycles.
import {
  COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX as thresholdPx,
  pointerMovedBeyondChipNavigateThreshold as thresholdPointerMoved,
} from "./chips/chip-navigate-threshold.js";
import { ChipShell } from "./chips/chip-shell.js";
import {
  COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX,
  pointerMovedBeyondChipNavigateThreshold,
} from "./chip-navigate-context.js";
import { pointerMovedBeyondChipNavigateThreshold as barrelPointerMoved } from "./index.js";

describe("chip-navigate-context", () => {
  it("evaluates Euclidean pointer travel against the navigation threshold", () => {
    expect(COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX).toBe(4);
    expect(pointerMovedBeyondChipNavigateThreshold({ x: 10, y: 20 }, { x: 13, y: 22 })).toBe(false);
    expect(pointerMovedBeyondChipNavigateThreshold({ x: 10, y: 20 }, { x: 14, y: 20 })).toBe(true);
    expect(pointerMovedBeyondChipNavigateThreshold({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(true);
    expect(pointerMovedBeyondChipNavigateThreshold({ x: 0, y: 0 }, { x: 3, y: 4 }, 6)).toBe(false);
    expect(pointerMovedBeyondChipNavigateThreshold({ x: 0, y: 0 }, { x: 3, y: 4 }, 5)).toBe(true);
  });

  it("loads chip-shell, chip-navigate-context, and composer barrel cleanly in order with shared exports", () => {
    expect(typeof ChipShell).toBe("function");
    expect(COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX).toBe(thresholdPx);
    expect(pointerMovedBeyondChipNavigateThreshold).toBe(thresholdPointerMoved);
    expect(barrelPointerMoved).toBe(thresholdPointerMoved);
  });
});
