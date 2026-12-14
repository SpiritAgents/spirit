import { AnimatedCount } from "./animated-count.js";
import { cn } from "../cn.js";

export type EditFileLineDelta = { added: number; removed: number };

export function EditFileLineDeltaBadge({
  delta,
  className,
  "aria-label": ariaLabel,
}: {
  delta: EditFileLineDelta;
  className?: string;
  "aria-label"?: string;
}) {
  if (delta.added <= 0 && delta.removed <= 0) {
    return null;
  }

  const accessibleText =
    ariaLabel ??
    [delta.added > 0 ? `+${delta.added}` : null, delta.removed > 0 ? `-${delta.removed}` : null]
      .filter(Boolean)
      .join(" ");

  return (
    <span
      dir="ltr"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-sans text-xs font-normal leading-none",
        className,
      )}
    >
      <span className="sr-only">{accessibleText}</span>
      {delta.added > 0 ? (
        <span
          aria-hidden
          className="inline-flex items-baseline leading-none text-emerald-600 dark:text-emerald-400"
        >
          <span className="leading-none">+</span>
          <AnimatedCount value={delta.added} className="text-emerald-600 dark:text-emerald-400" />
        </span>
      ) : null}
      {delta.removed > 0 ? (
        <span
          aria-hidden
          className="inline-flex items-baseline leading-none text-red-500 dark:text-red-400"
        >
          <span className="leading-none">-</span>
          <AnimatedCount value={delta.removed} className="text-red-500 dark:text-red-400" />
        </span>
      ) : null}
    </span>
  );
}
