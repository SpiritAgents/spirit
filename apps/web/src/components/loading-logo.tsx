import { SpiritLogo, spiritLogoMaskStyle } from "@spiritagent/brand";

export function LoadingLogo({ variant }: { variant: "launch" | "onboarding" }) {
  const launching = variant === "launch";
  return (
    <div className="relative shrink-0" aria-hidden>
      <SpiritLogo width={112} className={launching ? "block opacity-35" : "block"} />
      {/* Keep the highlight independent of the launch opacity. A soft edge lets white
          light read against the near-white onboarding stroke in dark mode. */}
      <div className="spirit-logo-highlight pointer-events-none absolute inset-0">
        <div className="absolute inset-0" style={spiritLogoMaskStyle()}>
          <div className="spirit-logo-sweep" data-repeat={launching} />
        </div>
      </div>
    </div>
  );
}
