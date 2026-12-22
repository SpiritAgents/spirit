import { Label as LabelPrimitive } from "@ui-sdk/react/label";
import type { ComponentProps } from "react";

import { cn } from "./cn.js";

export function Label({
  className,
  ...props
}: Omit<ComponentProps<typeof LabelPrimitive>, "className"> & { className?: string }) {
  return (
    <LabelPrimitive
      data-slot="label"
      className={cn(
        "flex cursor-pointer items-center gap-2 text-sm font-normal leading-none text-foreground select-none",
        "group-data-disabled:pointer-events-none group-data-disabled:opacity-50",
        "peer-disabled:cursor-default peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
