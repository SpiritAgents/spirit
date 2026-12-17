/** Semantic font-weight tokens; values match Tailwind defaults (400 / 500), usage aligned with desktop */
export const FONT_WEIGHT_NORMAL = "font-normal";
export const FONT_WEIGHT_MEDIUM = "font-medium";

/**
 * Script-aware display rhythm tokens backed by locale CSS custom properties in `index.css`.
 * Latin keeps tight editorial leading/tracking while CJK and Arabic relax both so square
 * em-box glyphs and cursive ligatures never crowd or collide.
 */
export const HERO_HEADING_RHYTHM =
  "leading-(--hero-heading-leading) tracking-(--hero-heading-tracking)";
export const DISPLAY_HEADING_RHYTHM =
  "leading-(--display-heading-leading) tracking-(--display-heading-tracking)";
export const SUBDISPLAY_HEADING_RHYTHM =
  "leading-(--subdisplay-heading-leading) tracking-(--subdisplay-heading-tracking)";

export const PAGE_TITLE_CLASS = `text-[1.75rem] ${HERO_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[2.15rem]`;
