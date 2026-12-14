import { Direction as DirectionPrimitive } from "radix-ui";
import type { ReactNode } from "react";

export type TextDirection = "ltr" | "rtl";

export type DirectionProviderProps = {
  dir: TextDirection;
  children?: ReactNode;
};

export function DirectionProvider({ dir, children }: DirectionProviderProps) {
  return (
    <DirectionPrimitive.DirectionProvider dir={dir}>
      {children}
    </DirectionPrimitive.DirectionProvider>
  );
}

export function useDirection(localDir?: TextDirection): TextDirection {
  return DirectionPrimitive.useDirection(localDir);
}
