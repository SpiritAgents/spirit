import { Sparkles } from "lucide-react";

import { cn } from "@spiritagent/ui/cn";

export function ProviderIcon({
  iconDataUrl,
  monochrome = false,
  className = "size-4",
}: {
  iconDataUrl?: string;
  monochrome?: boolean;
  className?: string;
}) {
  if (iconDataUrl && monochrome) {
    return (
      <span
        aria-hidden
        className={cn("inline-block shrink-0", className)}
        style={{
          backgroundColor: "currentColor",
          maskImage: `url(${JSON.stringify(iconDataUrl)})`,
          WebkitMaskImage: `url(${JSON.stringify(iconDataUrl)})`,
          maskSize: "contain",
          WebkitMaskSize: "contain",
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
        }}
      />
    );
  }
  if (iconDataUrl) {
    return (
      <img
        aria-hidden
        src={iconDataUrl}
        alt=""
        className={cn("shrink-0 object-contain", className)}
      />
    );
  }
  return (
    <Sparkles
      aria-hidden
      className={cn("shrink-0 text-muted-foreground", className)}
      strokeWidth={1.75}
    />
  );
}
