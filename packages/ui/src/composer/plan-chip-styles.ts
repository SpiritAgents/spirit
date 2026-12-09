import { FONT_WEIGHT_NORMAL } from "../typography.js";

// Translucent background: blends with the Composer frosted surface, avoiding opaque blocks mismatching the background tone
// Must be inline (not inline-flex): only then can the label text merge into the outer line box, giving the selection band the same height and color as plain text
// --chip-pad must equal the root px and --chip-mx the root mx: lets the two spacers extend over the selection
// band covering padding and margin (see chip-shell.tsx)
export const PLAN_CHIP_CLASS = `inline whitespace-nowrap rounded-md bg-orange-300/20 px-1.5 py-0.5 text-xs ${FONT_WEIGHT_NORMAL} leading-none text-yellow-600 mx-0.5 [--chip-pad:6px] [--chip-mx:2px] dark:bg-orange-300/15 dark:text-orange-300`;
