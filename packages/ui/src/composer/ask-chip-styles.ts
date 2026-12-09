import { FONT_WEIGHT_NORMAL } from "../typography.js";

// Semi-transparent background blends with the Composer frosted surface, avoiding opaque blocks that clash with the base tone
// Must be inline (not inline-flex): the label text merges into the outer line box so the selection band matches plain text in height and color
// --chip-pad must equal the root px, --chip-mx must equal the root mx: lets the two spacers extend to cover the
// padding and margin selection band (see chip-shell.tsx)
export const ASK_CHIP_CLASS = `inline whitespace-nowrap rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-xs ${FONT_WEIGHT_NORMAL} leading-none text-emerald-900 mx-0.5 [--chip-pad:6px] [--chip-mx:2px] dark:bg-emerald-500/15 dark:text-emerald-500`;
