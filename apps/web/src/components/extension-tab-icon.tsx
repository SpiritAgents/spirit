import { ExtensionIcon } from "@spiritagent/ui/chrome/extension-icon";

import { useResolvedExtensionIconUrl } from "@/contexts/extension-ui-grant-context";
import { extensionTabPackagedIconUrl } from "@/lib/extension-tab-frame";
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

  return <ExtensionIcon icon={icon} fileUrl={packagedUrl} className={className} />;
}
