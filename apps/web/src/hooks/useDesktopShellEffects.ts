import { useEffect, useLayoutEffect } from "react";

import { observeNativeTranslucentBackdrop } from "@spiritagent/ui/translucent-text-blend";
import { getElectronShellBridge } from "@/adapters/electron";
import {
  desktopNativeThemeForAppearance,
  getStoredAppearance,
  resolveDark,
  syncDesktopWindowFrame,
} from "@/lib/appearance";
import type { DesktopExtensionCssLayer } from "@spiritagent/api/types";

export type UseDesktopShellEffectsOptions = {
  isElectronShell: boolean;
  darwinElectronChrome: boolean;
  useTranslucency: boolean;
  extensionCss: DesktopExtensionCssLayer[] | undefined;
};

type SerializedExtensionCssLayer = [
  extensionId: string,
  sourcePath: string,
  media: string,
  cssText: string,
];

function serializeExtensionCssLayers(
  layers: readonly DesktopExtensionCssLayer[] | undefined,
): string {
  if (!layers || layers.length === 0) {
    return "";
  }
  return JSON.stringify(
    layers.map((layer): SerializedExtensionCssLayer => [
      layer.extensionId,
      layer.sourcePath,
      layer.media ?? "",
      layer.cssText,
    ]),
  );
}

export function useDesktopShellEffects({
  isElectronShell,
  darwinElectronChrome,
  useTranslucency,
  extensionCss,
}: UseDesktopShellEffectsOptions) {
  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.classList.toggle("spirit-desktop-native", isElectronShell);
    return () => {
      document.documentElement.classList.remove("spirit-desktop-native");
    };
  }, [isElectronShell]);

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const rootClassList = document.documentElement.classList;
    if (darwinElectronChrome) {
      rootClassList.add("spirit-desktop-darwin");
    } else {
      rootClassList.remove(
        "spirit-desktop-darwin",
        "spirit-desktop-darwin-fullscreen",
        "spirit-desktop-darwin-conversation-split",
      );
    }
    return () => {
      rootClassList.remove(
        "spirit-desktop-darwin",
        "spirit-desktop-darwin-fullscreen",
        "spirit-desktop-darwin-conversation-split",
      );
    };
  }, [darwinElectronChrome]);

  useEffect(() => {
    if (!darwinElectronChrome || typeof document === "undefined") {
      return;
    }
    const shell = getElectronShellBridge();
    if (!shell) {
      return;
    }
    let cancelled = false;
    let receivedLiveEvent = false;
    const applyFullscreenChrome = (fullScreen: boolean) => {
      document.documentElement.classList.toggle("spirit-desktop-darwin-fullscreen", fullScreen);
    };
    const unsubscribe = shell.subscribeWindowFullScreen((fullScreen) => {
      if (cancelled) {
        return;
      }
      receivedLiveEvent = true;
      applyFullscreenChrome(fullScreen);
    });
    void shell
      .getWindowFullScreen()
      .then((fullScreen) => {
        if (cancelled || receivedLiveEvent) {
          return;
        }
        applyFullscreenChrome(fullScreen);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [darwinElectronChrome]);

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.classList.toggle("spirit-desktop-translucency", useTranslucency);
    return () => {
      document.documentElement.classList.remove("spirit-desktop-translucency");
    };
  }, [useTranslucency]);

  useEffect(() => {
    if (typeof document === "undefined" || !isElectronShell) {
      return;
    }
    // Window sync on appearance change is handled by applyAppearanceToDocument (to avoid double IPC);
    // here we only refresh the window material with the current stored appearance when the translucency toggle changes
    const appearance = getStoredAppearance();
    syncDesktopWindowFrame(resolveDark(appearance), desktopNativeThemeForAppearance(appearance), {
      translucency: useTranslucency,
    });
  }, [useTranslucency, isElectronShell]);

  useEffect(() => {
    if (typeof document === "undefined" || !isElectronShell || !useTranslucency) {
      return;
    }
    return observeNativeTranslucentBackdrop(document);
  }, [isElectronShell, useTranslucency]);

  const extensionCssSignature = serializeExtensionCssLayers(extensionCss);

  useEffect(() => {
    if (typeof document === "undefined" || !extensionCssSignature) {
      return;
    }

    const layers = JSON.parse(extensionCssSignature) as SerializedExtensionCssLayer[];
    const createdNodes: HTMLStyleElement[] = [];
    for (const [extensionId, sourcePath, media, cssText] of layers) {
      const style = document.createElement("style");
      style.dataset.spiritExtensionCss = "true";
      style.dataset.extensionId = extensionId;
      style.dataset.sourcePath = sourcePath;
      if (media) {
        style.media = media;
      }
      style.textContent = cssText;
      document.head.append(style);
      createdNodes.push(style);
    }

    return () => {
      for (const node of createdNodes) {
        node.remove();
      }
    };
  }, [extensionCssSignature]);
}
