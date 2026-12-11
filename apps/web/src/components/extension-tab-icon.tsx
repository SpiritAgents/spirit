import { createElement } from "react";
import { getSpiritIconComponent } from "@spiritagent/icons";
import { Globe } from "@spiritagent/icons/globe";

import { useResolvedExtensionIconUrl } from "@/contexts/extension-ui-grant-context";
import { extensionTabPackagedIconUrl } from "@/lib/extension-tab-frame";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopExtensionDesktopTabRuntimeIcon } from "@spiritagent/api/types";

export function ExtensionTabIcon({
  extensionId,
  icon,
  className,
}: {
  extensionId: string;
  icon: DesktopExtensionDesktopTabRuntimeIcon;
  className?: string;
}) {
  const filePath = icon.type === "file" ? icon.path : undefined;
  const packagedUrl = useResolvedExtensionIconUrl(
    extensionId,
    filePath,
    filePath ? extensionTabPackagedIconUrl(extensionId, filePath) : undefined,
  );

  if (icon.type !== "spirit" && icon.monochrome) {
    const url = icon.type === "file" ? packagedUrl : icon.dataUrl;
    return (
      <span
        aria-hidden
        className={cn("inline-block shrink-0", className)}
        style={{
          backgroundColor: "currentColor",
          ...(url
            ? {
                maskImage: `url(${JSON.stringify(url)})`,
                maskSize: "contain",
                maskRepeat: "no-repeat",
                maskPosition: "center",
              }
            : {}),
        }}
      />
    );
  }
  if (icon.type === "file") {
    if (!packagedUrl) {
      return <span aria-hidden className={cn("inline-block shrink-0", className)} />;
    }
    return (
      <img aria-hidden src={packagedUrl} className={cn("shrink-0 object-contain", className)} />
    );
  }
  if (icon.type === "image") {
    return (
      <img aria-hidden src={icon.dataUrl} className={cn("shrink-0 object-contain", className)} />
    );
  }
  return createElement(getSpiritIconComponent(icon.name) ?? Globe, {
    className: cn("shrink-0", className),
    "aria-hidden": true,
    strokeWidth: 1.75,
  });
}
