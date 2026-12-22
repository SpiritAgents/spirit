import { createContext, useContext, type ReactNode } from "react";

export type TextDirection = "ltr" | "rtl";

export type DirectionProviderProps = {
  dir: TextDirection;
  children?: ReactNode;
};

const DirectionContext = createContext<TextDirection>("ltr");

export function DirectionProvider({ dir, children }: DirectionProviderProps) {
  return <DirectionContext.Provider value={dir}>{children}</DirectionContext.Provider>;
}

export function useDirection(localDir?: TextDirection): TextDirection {
  const inherited = useContext(DirectionContext);
  return localDir ?? inherited;
}
