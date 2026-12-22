import { renderElement } from "@ui-sdk/react/primitive";
import { isValidElement, type ComponentProps, type ReactNode } from "react";

export function asChildProps(asChild: boolean | undefined, children: ReactNode) {
  if (!asChild) return { children };
  if (!isValidElement<{ disabled?: boolean }>(children))
    throw new Error("asChild requires a single element");
  return { render: children, ...(children.props.disabled ? { disabled: true } : {}) };
}

export function Slot({ children, ...props }: ComponentProps<"span">) {
  if (!isValidElement(children)) throw new Error("Slot requires a single element");
  return renderElement("span", props, children);
}
