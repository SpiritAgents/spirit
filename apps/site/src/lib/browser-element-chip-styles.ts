import { FONT_WEIGHT_NORMAL } from "@/lib/typography";

/** Shared chip styles for composer, attachments, and message bubbles. */
const INLINE_CHIP_LAYOUT = `inline-flex items-center gap-1 px-0.5 py-0.5 text-xs ${FONT_WEIGHT_NORMAL} leading-none select-none align-middle mx-0.5`;

export const BROWSER_ELEMENT_CHIP_CLASS = `${INLINE_CHIP_LAYOUT} text-spirit-blue`;

export const BROWSER_ELEMENT_CHIP_ICON_CLASS = "text-spirit-blue";
