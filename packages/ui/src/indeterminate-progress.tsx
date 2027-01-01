import type { ComponentProps } from "react";
import { cn } from "./cn.js";

export type IndeterminateProgressProps = Omit<
  ComponentProps<"div">,
  "children" | "role" | "aria-valuenow"
>;

export function IndeterminateProgress({ className, ...props }: IndeterminateProgressProps) {
  return (
    <div
      {...props}
      role="progressbar"
      data-slot="indeterminate-progress"
      className={cn("relative h-1 w-full overflow-hidden rounded-full bg-current/10", className)}
    />
  );
}
