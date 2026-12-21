import type { CSSProperties, ReactElement, SVGProps } from "react";

export type SpiritLogoProps = Omit<SVGProps<SVGSVGElement>, "width" | "height" | "viewBox"> & {
  width?: number;
};

export function SpiritLogo(props: SpiritLogoProps): ReactElement;
export function spiritLogoMaskStyle(): CSSProperties;
