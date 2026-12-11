import { LoaderCircle } from "@spiritagent/icons/loader-circle";

import type { ComponentProps } from "react";

import { cn } from "./cn.js";

export type SpinnerProps = Omit<ComponentProps<typeof LoaderCircle>, "strokeWidth"> & {
  strokeWidth?: ComponentProps<typeof LoaderCircle>["strokeWidth"];
};

export function Spinner({ className, strokeWidth = 1.75, ...props }: SpinnerProps) {
  return (
    <LoaderCircle
      data-slot="spinner"
      aria-hidden={props["aria-label"] ? undefined : true}
      className={cn("size-4 animate-spin", className)}
      strokeWidth={strokeWidth}
      {...props}
    />
  );
}
