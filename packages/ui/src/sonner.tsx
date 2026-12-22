import type { CSSProperties } from "react";
import { Toaster as SonnerToaster, type ToasterProps } from "sonner";

import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW } from "./chrome.js";
import { cn } from "./cn.js";
import { useDirection } from "./direction.js";

export function Toaster({
  className,
  theme = "system",
  dir,
  position,
  style,
  toastOptions,
  ...props
}: ToasterProps) {
  const inheritedDir = useDirection();
  const resolvedDir = dir ?? inheritedDir;
  const effectiveDirection = resolvedDir === "auto" ? inheritedDir : resolvedDir;
  const resolvedPosition =
    position ?? (effectiveDirection === "rtl" ? "bottom-left" : "bottom-right");

  return (
    <SonnerToaster
      theme={theme}
      dir={resolvedDir}
      position={resolvedPosition}
      className={cn("toaster group", className)}
      style={
        {
          fontFamily: "var(--font-sans)",
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "color-mix(in oklab, var(--border) 80%, transparent)",
          "--border-radius": "var(--radius)",
          ...style,
        } as CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        classNames: {
          ...toastOptions?.classNames,
          toast: cn(DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW, toastOptions?.classNames?.toast),
        },
      }}
      {...props}
    />
  );
}
