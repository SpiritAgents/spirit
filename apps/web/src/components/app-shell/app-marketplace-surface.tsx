import { Suspense, lazy } from "react";

import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";
import { cn } from "@spiritagent/ui/cn";
import type { DesktopSnapshot } from "@spiritagent/api/types";

const MarketplaceView = lazy(() =>
  import("@/components/marketplace-view").then((mod) => ({ default: mod.MarketplaceView })),
);

type SurfaceNav = ReturnType<typeof useAppSurfaceNavigation>;

export interface AppMarketplaceSurfaceProps {
  useTranslucency: boolean;
  useContentTranslucency: boolean;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  surfaceNav: SurfaceNav;
}

export function AppMarketplaceSurface({
  useTranslucency,
  useContentTranslucency,
  runtime,
  snapshot,
  surfaceNav,
}: AppMarketplaceSurfaceProps) {
  return (
    <div
      data-spirit-surface="marketplace-layout"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        desktopTranslucencyTintClass(useContentTranslucency),
      )}
    >
      <DesktopLayoutChromeBar useTranslucency={useTranslucency} showWorkspaceToggle={false} />
      <Suspense fallback={null}>
        <MarketplaceView
          detailExtensionId={surfaceNav.selectedMarketplaceExtensionId}
          onOpenExtensionDetail={surfaceNav.handleOpenMarketplaceDetail}
          onCloseExtensionDetail={surfaceNav.handleCloseMarketplaceDetail}
          useTranslucency={useContentTranslucency}
          snapshot={snapshot}
          providerCatalog={runtime.providerCatalog}
          extensionsBusy={
            runtime.busyAction === "extensions" || runtime.busyAction === "extensionsImport"
          }
          extensionsInstalling={runtime.busyAction === "extensionsImport"}
          onImportExtension={runtime.importExtension}
          onInstallMarketplaceExtension={runtime.installMarketplaceExtension}
          onUpdateExtension={runtime.updateExtension}
          onAddMarketplaceSource={runtime.addMarketplaceSource}
          onRemoveMarketplaceSource={runtime.removeMarketplaceSource}
          onPickMarketplaceDirectory={
            runtime.hostKind === "electron" ? runtime.pickWorkspaceDirectory : undefined
          }
          onDeleteExtension={runtime.deleteExtension}
          onSetExtensionEnabled={runtime.setExtensionEnabled}
          onInvokeExtensionAction={runtime.invokeExtensionAction}
          supportsExtensionActions={true}
          onGenerateExtensionNavigate={() => {
            surfaceNav.handlePrefillComposerSkillChip("create-extension");
          }}
        />
      </Suspense>
    </div>
  );
}
