import type { TextDirection } from "@/i18n/config";

export type OgTemplateLayout = {
  direction: TextDirection;
  sectionFlexDirection: "row" | "row-reverse";
  logoAnchor: { left: number } | { right: number };
  contentAnchor: { left: number } | { right: number };
  contentAlignItems: "flex-start" | "flex-end";
  textAlign: "left" | "right";
};

export function getOgTemplateLayout(direction: TextDirection): OgTemplateLayout {
  if (direction === "rtl") {
    return {
      direction,
      sectionFlexDirection: "row-reverse",
      logoAnchor: { right: 46 },
      contentAnchor: { right: 61 },
      contentAlignItems: "flex-end",
      textAlign: "right",
    };
  }
  return {
    direction,
    sectionFlexDirection: "row",
    logoAnchor: { left: 46 },
    contentAnchor: { left: 61 },
    contentAlignItems: "flex-start",
    textAlign: "left",
  };
}
