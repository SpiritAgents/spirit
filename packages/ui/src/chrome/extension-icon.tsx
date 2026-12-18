import { createElement } from "react";
import { getSpiritIconComponent } from "@spiritagent/icons";
import { Globe } from "@spiritagent/icons/globe";

import { cn } from "../cn.js";

type ExtensionIconSource =
  | { type: "spirit"; name: string }
  | { type: "image"; dataUrl: string; monochrome?: boolean }
  | { type: "file"; path: string; monochrome?: boolean };

/** File URLs must be resolved by the owner of the UI asset grant. */
export function ExtensionIcon({
  icon,
  fileUrl,
  className,
}: {
  icon: ExtensionIconSource;
  fileUrl?: string;
  className?: string;
}) {
  if (icon.type === "spirit") {
    return createElement(getSpiritIconComponent(icon.name) ?? Globe, {
      className: cn("shrink-0", className),
      "aria-hidden": true,
      strokeWidth: 1.75,
    });
  }
  const url = icon.type === "file" ? fileUrl : icon.dataUrl;
  if (!url) {
    return <span aria-hidden className={cn("inline-block shrink-0", className)} />;
  }
  if (icon.monochrome) {
    return (
      <span
        aria-hidden
        className={cn("inline-block shrink-0", className)}
        style={{
          backgroundColor: "currentColor",
          maskImage: `url(${JSON.stringify(url)})`,
          maskSize: "contain",
          maskRepeat: "no-repeat",
          maskPosition: "center",
        }}
      />
    );
  }
  return <img alt="" aria-hidden src={url} className={cn("shrink-0 object-contain", className)} />;
}
