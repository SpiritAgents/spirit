// The Apple layer uses this same path and optical placement on a 1024-unit canvas.
export const SPIRIT_MARK_PATH =
  "M0 0L141.409 69.4512L70.7825 78.2408C61.5778 79.3863 53.5378 85.016 49.3132 93.2737L16.8979 156.635L0 0Z";
export const LOGO_TRANSFORM = "translate(270.46 214.688) scale(4.16)";
export const MARK_STROKE = 32 / 4.16;

// Include the round joins at the tips, without the square logo's optical padding.
export const MARK_VIEW_BOX = "-3.85 -3.85 149.11 164.335";

export function markSvg(color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEW_BOX}">
  <path d="${SPIRIT_MARK_PATH}" fill="none" stroke="${color}" stroke-width="${MARK_STROKE}" stroke-linejoin="round"/>
</svg>
`;
}

export function logoPathSvg(color, stroke = MARK_STROKE) {
  return `<path transform="${LOGO_TRANSFORM}" d="${SPIRIT_MARK_PATH}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linejoin="round"/>`;
}

export function logoSvg({ size = 1024, theme, rounded = false } = {}) {
  // Keep at least one device pixel for the smallest raster and favicon outputs.
  const stroke = Math.max(32, 1024 / size) / 4.16;
  const color = theme === "dark" ? "#fff" : "#000";
  const background = theme === "dark" ? "#000" : "#fff";
  const style = theme
    ? ""
    : "  <style>@media(prefers-color-scheme:dark){rect{fill:#000}path{stroke:#fff}}</style>\n";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
${style}  <rect width="1024" height="1024"${rounded ? ' rx="224"' : ""} fill="${background}"/>
  ${logoPathSvg(color, stroke)}
</svg>
`;
}
