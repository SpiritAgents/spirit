import { useState } from "react";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { cn } from "@spiritagent/ui/cn";

import { ExtensionPageHost } from "@/components/extension-page-host";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import type { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { desktopTranslucencyTintClass } from "@/lib/desktop-translucency-surface";
import { extensionPageKey, type ExtensionPageDescriptor } from "@/lib/extension-navigation";

export function AppExtensionPageSurface({
  useTranslucency,
  useContentTranslucency,
  page,
  runtime,
  snapshot,
  surfaceNav,
  onShortcut,
}: {
  useTranslucency: boolean;
  useContentTranslucency: boolean;
  page: ExtensionPageDescriptor;
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot;
  surfaceNav: ReturnType<typeof useAppSurfaceNavigation>;
  onShortcut: (action: unknown) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <div
      data-spirit-surface="extension-page-layout"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        desktopTranslucencyTintClass(useContentTranslucency),
      )}
    >
      <DesktopLayoutChromeBar useTranslucency={useTranslucency} showWorkspaceToggle={false} />
      <ExtensionPageHost
        key={JSON.stringify([
          extensionPageKey(page),
          page.path,
          page.version,
          page.installedAtUnixMs,
          attempt,
        ])}
        page={page}
        runtime={runtime}
        snapshot={snapshot}
        navigation={surfaceNav}
        onShortcut={onShortcut}
        useTranslucency={useContentTranslucency}
        onRetry={() => setAttempt((previous) => previous + 1)}
      />
    </div>
  );
}
