import { createElement, forwardRef, type ReactNode, type SVGProps } from "react";

import { defaultAttributes } from "./default-attributes.js";

export type SpiritIconNode = Array<[tag: string, attrs: Record<string, string | number>]>;

export type SpiritIconProps = Omit<SVGProps<SVGSVGElement>, "color" | "ref" | "strokeWidth"> & {
  size?: number | string;
  color?: string;
  strokeWidth: number | string;
};

function hasA11yProp(props: SVGProps<SVGSVGElement>): boolean {
  return props["aria-label"] != null || props["aria-labelledby"] != null || props.role != null;
}

function toPascalCase(name: string): string {
  return name
    .split("-")
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join("");
}

export function createSpiritIcon(name: string, iconNode: SpiritIconNode) {
  const baseClassName = `spirit-icon spirit-icon-${name}`;
  const staticChildren: readonly ReactNode[] = Object.freeze(
    iconNode.map(([tag, attrs], index) =>
      createElement(tag, { key: attrs.key ?? index, ...attrs }),
    ),
  );

  const Component = forwardRef<SVGSVGElement, SpiritIconProps>(
    ({ size = 24, color = "currentColor", strokeWidth, className, children, ...rest }, ref) => {
      const svgProps: Record<string, unknown> = {
        ref,
        ...defaultAttributes,
        width: size,
        height: size,
        stroke: color,
        strokeWidth,
        className: className ? `${baseClassName} ${className}` : baseClassName,
      };
      if (children == null && !hasA11yProp(rest)) {
        svgProps["aria-hidden"] = true;
      }
      Object.assign(svgProps, rest);

      return createElement(
        "svg",
        svgProps,
        children == null ? staticChildren : [...staticChildren, children],
      );
    },
  );

  Component.displayName = toPascalCase(name);
  return Component;
}
