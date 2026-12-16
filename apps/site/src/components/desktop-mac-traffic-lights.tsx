import { cn } from "@spiritagent/ui/cn";

type DesktopMacTrafficLightsProps = {
  className?: string;
};

/** macOS traffic-light decoration for the Landing preview (aligned with the Desktop hiddenInset top-bar safe area). */
export function DesktopMacTrafficLights({ className }: DesktopMacTrafficLightsProps) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute top-0 left-0 z-30 flex h-8 w-[4.875rem] items-start gap-2 pt-4 pl-4",
        className,
      )}
      aria-hidden
    >
      <span className="size-3.5 rounded-full bg-black/10 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] dark:bg-[#1a1a1a] dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]" />
      <span className="size-3.5 rounded-full bg-black/10 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] dark:bg-[#1a1a1a] dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]" />
      <span className="size-3.5 rounded-full bg-black/10 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] dark:bg-[#1a1a1a] dark:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]" />
    </div>
  );
}
