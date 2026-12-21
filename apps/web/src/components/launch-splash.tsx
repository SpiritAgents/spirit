import { getElectronShellBridge } from "@/adapters/electron";
import { useEffect, useLayoutEffect, useState } from "react";

import { desktopFullscreenOverlayTintClass } from "@/lib/desktop-translucency-surface";
import type { ShellOverlayPhase } from "@/lib/desktop-shell";
import { SpiritLogo, spiritLogoMaskStyle } from "@spiritagent/brand";
import { cn } from "@spiritagent/ui/cn";

const EXIT_MS = 520;

type Phase = "running" | "leaving" | "gone";

type LaunchSplashProps = {
  /** When true the loading state is shown; when it becomes false, the exit animation plays and then it unmounts */
  active: boolean;
  /** translucency (Win Mica / macOS Vibrancy): when enabled, uses the fullscreen overlay tint (`bg-background/70`). */
  useTranslucency?: boolean;
  /** Phase changes during the mount lifetime (so the host does not reveal app-body early, before leaving). */
  onPhaseChange?: (phase: ShellOverlayPhase) => void;
};

export function LaunchSplash({
  active,
  useTranslucency = false,
  onPhaseChange,
}: LaunchSplashProps) {
  const [phase, setPhase] = useState<Phase>(() => (active ? "running" : "gone"));
  if (active && phase !== "running") {
    setPhase("running");
  }
  if (!active && phase === "running") {
    setPhase("leaving");
  }

  useEffect(() => {
    if (phase !== "leaving") {
      return;
    }
    const id = window.setTimeout(() => {
      setPhase("gone");
    }, EXIT_MS);
    return () => window.clearTimeout(id);
  }, [phase]);

  useLayoutEffect(() => {
    onPhaseChange?.(phase);
  }, [onPhaseChange, phase]);

  useLayoutEffect(() => {
    if (!active || phase !== "running") {
      return;
    }
    getElectronShellBridge()?.notifyLaunchSplashReady();
  }, [active, phase]);

  if (phase === "gone") {
    return null;
  }

  const exiting = phase === "leaving";

  return (
    <div
      data-spirit-surface="launch-splash"
      aria-hidden={exiting}
      className={cn(
        "fixed inset-0 z-[200] flex items-center justify-center",
        desktopFullscreenOverlayTintClass(useTranslucency),
        "transition-opacity duration-500 ease-out motion-reduce:duration-200",
        exiting ? "pointer-events-none opacity-0" : "opacity-100",
      )}
    >
      <div
        className={cn(
          "relative shrink-0 transition-[opacity,transform] duration-[420ms] ease-out motion-reduce:duration-150",
          exiting ? "scale-[0.97] opacity-0 motion-reduce:scale-100" : "scale-100 opacity-100",
        )}
      >
        <SpiritLogo width={112} className="block opacity-35" />
        {/* Keep the white sweep independent of the faint base outline. */}
        <div className="spirit-logo-highlight pointer-events-none absolute inset-0" aria-hidden>
          <div className="absolute inset-0" style={spiritLogoMaskStyle()}>
            <div className="spirit-logo-sweep" />
          </div>
        </div>
      </div>
    </div>
  );
}
