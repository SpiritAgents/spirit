import { FONT_WEIGHT_NORMAL } from "../typography.js";

// Keep --chip-pad and --chip-mx in sync with px and mx so selection spacers cover both.
export const SKILL_CHIP_CLASS = `inline whitespace-nowrap px-0.5 py-0.5 text-sm ${FONT_WEIGHT_NORMAL} leading-none text-yellow-600 mx-0.5 [--chip-pad:2px] [--chip-mx:2px] dark:text-amber-400`;
