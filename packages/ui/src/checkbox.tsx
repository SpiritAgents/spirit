import { Check } from "@spiritagent/icons/check";
import { Minus } from "lucide-react";

import { Checkbox as CheckboxPrimitive, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import type { ComponentProps } from "react";

import { DESKTOP_OUTLINE_BORDER } from "./chrome.js";
import { cn } from "./cn.js";

export function Checkbox({
  className,
  ...props
}: Omit<ComponentProps<typeof CheckboxPrimitive>, "className"> & { className?: string }) {
  return (
    <CheckboxPrimitive
      data-slot="checkbox"
      className={cn(
        "peer relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-background text-primary-foreground outline-none",
        "content-translucent:data-unchecked:bg-content-translucent-fill",
        DESKTOP_OUTLINE_BORDER,
        "after:absolute after:-inset-x-3 after:-inset-y-2",
        "data-checked:border-primary data-checked:bg-primary",
        "data-indeterminate:border-primary data-indeterminate:bg-primary",
        "enabled:hover:data-unchecked:border-outline-border-hover enabled:hover:data-unchecked:bg-outline-fill",
        "focus-visible:ring-2 focus-visible:ring-ring/50",
        "disabled:cursor-default disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxIndicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current"
      >
        {({ indeterminate }) =>
          indeterminate ? (
            <Minus className="size-3.5" aria-hidden strokeWidth={1.75} />
          ) : (
            <Check className="size-3.5" strokeWidth={1.75} />
          )
        }
      </CheckboxIndicator>
    </CheckboxPrimitive>
  );
}
