import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useDirection } from "@spiritagent/ui/direction";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@spiritagent/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@spiritagent/ui/select";
import { SelectField } from "@spiritagent/ui/virtual-select";
import type {
  AutomationTimeSchedule,
  AutomationWeekday,
} from "@spiritagent/extension-sdk/automation";

const WEEKDAY_OPTIONS: Array<{ value: AutomationWeekday; labelKey: string }> = [
  { value: 0, labelKey: "automations.schedule.weekday0" },
  { value: 1, labelKey: "automations.schedule.weekday1" },
  { value: 2, labelKey: "automations.schedule.weekday2" },
  { value: 3, labelKey: "automations.schedule.weekday3" },
  { value: 4, labelKey: "automations.schedule.weekday4" },
  { value: 5, labelKey: "automations.schedule.weekday5" },
  { value: 6, labelKey: "automations.schedule.weekday6" },
];

function timeOptions(length: number) {
  return Array.from({ length }, (_, index) => ({
    value: String(index),
    label: String(index).padStart(2, "0"),
  }));
}

const HOUR_OPTIONS = timeOptions(24);
const MINUTE_OPTIONS = timeOptions(60);

function resolveDailyTime(schedule: AutomationTimeSchedule): { hour: number; minute: number } {
  if (schedule.kind === "daily" || schedule.kind === "weekly") {
    return { hour: schedule.hour, minute: schedule.minute };
  }
  return { hour: 20, minute: 0 };
}

function resolveWeeklyWeekday(schedule: AutomationTimeSchedule): AutomationWeekday {
  if (schedule.kind === "weekly") {
    return schedule.weekday;
  }
  return 1;
}

function toDailySchedule(
  schedule: AutomationTimeSchedule,
): Extract<AutomationTimeSchedule, { kind: "daily" }> {
  const { hour, minute } = resolveDailyTime(schedule);
  return { kind: "daily", hour, minute };
}

function toWeeklySchedule(
  schedule: AutomationTimeSchedule,
): Extract<AutomationTimeSchedule, { kind: "weekly" }> {
  const { hour, minute } = resolveDailyTime(schedule);
  return { kind: "weekly", weekday: resolveWeeklyWeekday(schedule), hour, minute };
}

type AutomationScheduleMenuProps = {
  schedule: AutomationTimeSchedule;
  disabled?: boolean;
  onScheduleChange(schedule: AutomationTimeSchedule): void;
};

export function AutomationTimeScheduleOptions({
  schedule,
  disabled,
  onScheduleChange,
}: AutomationScheduleMenuProps) {
  const { t } = useTranslation();

  return (
    <>
      <DropdownMenuItem disabled={disabled} onSelect={() => onScheduleChange({ kind: "hourly" })}>
        {t("automations.schedule.hourly")}
      </DropdownMenuItem>
      <DailyScheduleSub
        title={t("automations.schedule.daily")}
        schedule={schedule}
        onScheduleChange={onScheduleChange}
      />
      <WeeklyScheduleSub
        title={t("automations.schedule.weekly")}
        schedule={schedule}
        onScheduleChange={onScheduleChange}
      />
    </>
  );
}

function ScheduleSubmenu({
  title,
  activate,
  children,
}: {
  title: string;
  activate(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const forward = useDirection() === "rtl" ? "ArrowLeft" : "ArrowRight";
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        onClick={activate}
        onKeyDown={(event) => {
          if (event.repeat) return;
          if (event.key === "Enter" || event.key === " ") activate();
          else if (event.key !== forward) return;
          // The panel mounts after the trigger's keydown, and has no menu items
          // for the SDK to focus. Leave a user who already moved focus alone.
          const trigger = event.currentTarget;
          requestAnimationFrame(() => {
            if (trigger.ownerDocument.activeElement !== trigger) return;
            panel.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
          });
        }}
      >
        {title}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        ref={panel}
        className="z-[130] p-0"
        onKeyDownCapture={(event) => {
          if (event.key !== "Tab") return;
          const fields = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role="combobox"]'),
          );
          const current = fields.indexOf(event.target as HTMLElement);
          const next = fields[current + (event.shiftKey ? -1 : 1)];
          if (current < 0 || !next) return;
          event.preventDefault();
          next.focus();
        }}
      >
        {children}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function DailyScheduleSub({
  title,
  schedule,
  onScheduleChange,
}: {
  title: string;
  schedule: AutomationTimeSchedule;
  onScheduleChange(schedule: AutomationTimeSchedule): void;
}) {
  const { hour, minute } = resolveDailyTime(schedule);
  const activateDaily = () => onScheduleChange(toDailySchedule(schedule));

  return (
    <ScheduleSubmenu title={title} activate={activateDaily}>
      <div className="w-56 p-3">
        <ScheduleTimeFields
          hour={hour}
          minute={minute}
          onHourChange={(nextHour) => onScheduleChange({ kind: "daily", hour: nextHour, minute })}
          onMinuteChange={(nextMinute) =>
            onScheduleChange({ kind: "daily", hour, minute: nextMinute })
          }
        />
      </div>
    </ScheduleSubmenu>
  );
}

function WeeklyScheduleSub({
  title,
  schedule,
  onScheduleChange,
}: {
  title: string;
  schedule: AutomationTimeSchedule;
  onScheduleChange(schedule: AutomationTimeSchedule): void;
}) {
  const { t } = useTranslation();
  const { hour, minute } = resolveDailyTime(schedule);
  const weekday = resolveWeeklyWeekday(schedule);
  const activateWeekly = () => onScheduleChange(toWeeklySchedule(schedule));

  return (
    <ScheduleSubmenu title={title} activate={activateWeekly}>
      <div className="w-56 space-y-3 p-3">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("automations.schedule.weekday")}</p>
          <Select
            value={String(weekday)}
            onValueChange={(value) => {
              onScheduleChange({
                kind: "weekly",
                weekday: Number(value) as AutomationWeekday,
                hour,
                minute,
              });
            }}
          >
            <SelectTrigger aria-label={t("automations.schedule.weekday")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-[140]">
              {WEEKDAY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={String(option.value)}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ScheduleTimeFields
          hour={hour}
          minute={minute}
          onHourChange={(nextHour) =>
            onScheduleChange({ kind: "weekly", weekday, hour: nextHour, minute })
          }
          onMinuteChange={(nextMinute) =>
            onScheduleChange({ kind: "weekly", weekday, hour, minute: nextMinute })
          }
        />
      </div>
    </ScheduleSubmenu>
  );
}

function ScheduleTimeFields({
  hour,
  minute,
  onHourChange,
  onMinuteChange,
}: {
  hour: number;
  minute: number;
  onHourChange(value: number): void;
  onMinuteChange(value: number): void;
}) {
  const { t } = useTranslation();

  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t("automations.schedule.hour")}</p>
        <SelectField
          aria-label={t("automations.schedule.hour")}
          value={String(hour)}
          onValueChange={(value) => onHourChange(Number(value))}
          items={HOUR_OPTIONS}
          contentClassName="z-[150]"
        />
      </div>
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t("automations.schedule.minute")}</p>
        <SelectField
          aria-label={t("automations.schedule.minute")}
          value={String(minute)}
          onValueChange={(value) => onMinuteChange(Number(value))}
          items={MINUTE_OPTIONS}
          contentClassName="z-[150]"
        />
      </div>
    </div>
  );
}
