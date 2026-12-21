import { FONT_WEIGHT_NORMAL } from "../typography.js";

export const COMPOSER_CHIP_ICON_SIZE_PX = 12;

// Keep --chip-pad and --chip-mx in sync with padding and margins. ChipShell uses
// both values to extend the selection tint over the entire chip.
export const INLINE_CHIP_LAYOUT = `inline whitespace-nowrap px-0.5 py-0.5 text-sm ${FONT_WEIGHT_NORMAL} leading-none mx-0.5 [--chip-pad:2px] [--chip-mx:2px]`;

export const COMPOSER_INLINE_CHIP_TEXT_CLASS = "text-spirit-blue";

export const COMPOSER_INLINE_CHIP_ICON_CLASS = "text-spirit-blue";

export const COMPOSER_INLINE_CHIP_CLASS = `${INLINE_CHIP_LAYOUT} ${COMPOSER_INLINE_CHIP_TEXT_CLASS}`;

/**
 * Read-only chip for message bubbles. Same `inline` line box as Composer so the label shares a
 * baseline with adjacent text. Center the size-3 SVG on the font's cap height. CSS middle
 * uses half the x-height, which puts the icon below uppercase and CJK text.
 */
export const MESSAGE_BUBBLE_CHIP_LAYOUT = `${INLINE_CHIP_LAYOUT} [&>svg]:me-1 [&>svg]:inline-block [&>svg]:align-[calc(0.5cap-0.375rem)]`;

export const MESSAGE_BUBBLE_CHIP_CLASS = `${MESSAGE_BUBBLE_CHIP_LAYOUT} ${COMPOSER_INLINE_CHIP_TEXT_CLASS}`;
