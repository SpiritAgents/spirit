export const SPIRIT_MARK_PATH: string;
export const LOGO_TRANSFORM: string;
export const MARK_STROKE: number;
export const MARK_VIEW_BOX: string;
export function markSvg(color: string): string;
export function logoSvg(options?: {
  size?: number;
  theme?: "light" | "dark";
  rounded?: boolean;
}): string;
export function logoPathSvg(color: string, stroke?: number): string;
