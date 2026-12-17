import { FONT_WEIGHT_NORMAL } from "../typography.js";

export const COMPOSER_CHIP_ICON_SIZE_PX = 12;

// Keep --chip-pad and --chip-mx in sync with padding and margins. ChipShell uses
// both values to extend the selection tint over the entire chip.
const INLINE_CHIP_LAYOUT = `inline whitespace-nowrap px-0.5 py-0.5 text-sm ${FONT_WEIGHT_NORMAL} leading-none mx-0.5 [--chip-pad:2px] [--chip-mx:2px]`;

export const COMPOSER_INLINE_CHIP_TEXT_CLASS = "text-blue-500 dark:text-blue-400";

export const COMPOSER_INLINE_CHIP_ICON_CLASS = "text-blue-500 dark:text-blue-400";

export const COMPOSER_INLINE_CHIP_CLASS = `${INLINE_CHIP_LAYOUT} ${COMPOSER_INLINE_CHIP_TEXT_CLASS}`;

/**
 * Read-only chip for message bubbles. Same `inline` line box as Composer so the label shares a
 * baseline with adjacent text. Override Preflight's svg{display:block} so the icon stays on the
 * same line (Composer uses a 1em slot instead).
 */
export const MESSAGE_BUBBLE_CHIP_CLASS = `inline whitespace-nowrap px-0.5 py-0.5 text-sm ${FONT_WEIGHT_NORMAL} leading-none mx-0.5 [&>svg]:me-1 [&>svg]:inline-block [&>svg]:align-middle ${COMPOSER_INLINE_CHIP_TEXT_CLASS}`;
