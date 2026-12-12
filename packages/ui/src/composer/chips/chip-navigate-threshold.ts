/** Pointer travel budget for a chip click to still count as a navigation (not a drag). */
export const COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX = 4;

export function pointerMovedBeyondChipNavigateThreshold(
  start: { x: number; y: number },
  end: { x: number; y: number },
  thresholdPx = COMPOSER_CHIP_NAVIGATE_POINTER_THRESHOLD_PX,
): boolean {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  return dx * dx + dy * dy >= thresholdPx * thresholdPx;
}
