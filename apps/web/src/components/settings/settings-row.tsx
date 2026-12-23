import type { ReactNode } from "react";

import {
  SETTINGS_ROW_ANCHOR_CLASS,
  settingsAnchorProps,
} from "@/components/settings/settings-anchor";
import { Label } from "@spiritagent/ui/label";
import { DESKTOP_SETTINGS_LABEL_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

export function SettingsRow({
  anchor,
  label,
  description,
  htmlFor,
  children,
  className,
}: {
  anchor: string;
  label: string;
  description?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      {...settingsAnchorProps(anchor)}
      className={cn(
        SETTINGS_ROW_ANCHOR_CLASS,
        "flex flex-col gap-3 border-b border-settings-card-divider py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        className,
      )}
    >
      <div className="min-w-0 sm:max-w-[42%]">
        <Label htmlFor={htmlFor} className={DESKTOP_SETTINGS_LABEL_CLASS}>
          {label}
        </Label>
        {description ? (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div
        data-settings-control
        className="min-w-0 w-full sm:w-auto sm:max-w-[min(24rem,52vw)] sm:flex-1 sm:flex sm:justify-end"
      >
        {children}
      </div>
    </div>
  );
}
