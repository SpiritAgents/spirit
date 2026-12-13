export type HeroDesktopVariant = "agent" | "designMode";

export const DEFAULT_HERO_DESKTOP_VARIANT: HeroDesktopVariant = "agent";

export const HERO_DESKTOP_VARIANTS: readonly HeroDesktopVariant[] = ["agent", "designMode"];

export function isHeroDesignModeVariant(variant: HeroDesktopVariant): boolean {
  return variant === "designMode";
}
