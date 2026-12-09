import type { CSSProperties, ReactElement, SVGProps } from "react";

export function createOpticalLogoSvg(sourceSvg: string, size: number): string;

/** For the splash shimmer mask: matches the glass glyph outline */
export function spiritGlassLogoMaskStyle(): CSSProperties;

export type SpiritGlassLogoProps = Omit<SVGProps<SVGSVGElement>, "width" | "height" | "viewBox"> & {
  /** Rendered width (px); height is derived from the viewBox aspect ratio */
  width?: number;
};

export function SpiritGlassLogo(props: SpiritGlassLogoProps): ReactElement;
