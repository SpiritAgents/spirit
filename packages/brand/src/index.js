import { createElement } from "react";
import { logoPathSvg, LOGO_TRANSFORM, MARK_STROKE, SPIRIT_MARK_PATH } from "./mark.js";

const SPIRIT_LOGO_PATH_ELEMENT = createElement("path", {
  transform: LOGO_TRANSFORM,
  d: SPIRIT_MARK_PATH,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: MARK_STROKE,
  strokeLinejoin: "round",
});

/** Padded product logo on the surrounding surface. */
export function SpiritLogo({ width = 72, ...props }) {
  return createElement(
    "svg",
    {
      "aria-hidden": true,
      width,
      height: width,
      viewBox: "0 0 1024 1024",
      ...props,
    },
    SPIRIT_LOGO_PATH_ELEMENT,
  );
}

// The loading sweep only crosses the stroke. The center stays transparent.
const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${logoPathSvg("white")}</svg>`;
const mask = `url("data:image/svg+xml,${encodeURIComponent(maskSvg)}") center / contain no-repeat`;
const MASK_STYLE = Object.freeze({ mask, WebkitMask: mask });

export function spiritLogoMaskStyle() {
  return MASK_STYLE;
}
