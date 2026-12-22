"use client";

import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { Globe } from "@spiritagent/icons/globe";
import { Monitor, Moon, Sun } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { useDirection } from "@spiritagent/ui/direction";

import {
  getLocaleLabel,
  isSupportedLocale,
  SUPPORTED_LOCALES,
  switchLocalePath,
} from "@/i18n/config";
import { useI18n } from "@/i18n/provider";
import { cn } from "@spiritagent/ui/cn";

type ThemeOption = "system" | "light" | "dark";

const THEME_OPTIONS: readonly {
  value: ThemeOption;
  labelKey: "themeSystem" | "themeLight" | "themeDark";
  icon: typeof Monitor;
}[] = [
  { value: "system", labelKey: "themeSystem", icon: Monitor },
  { value: "light", labelKey: "themeLight", icon: Sun },
  { value: "dark", labelKey: "themeDark", icon: Moon },
];

const emptySubscribe = () => () => {};

function useHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

export function SiteThemeSwitcher() {
  const { messages } = useI18n();
  const fm = messages.footer;
  const { theme, setTheme } = useTheme();
  const dir = useDirection();
  const isRtl = dir === "rtl";
  const hydrated = useHydrated();
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const activeTheme: ThemeOption =
    hydrated && (theme === "light" || theme === "dark" || theme === "system") ? theme : "system";

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") {
      nextIndex = (index + 1) % THEME_OPTIONS.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else if (event.key === "ArrowRight") {
      const step = isRtl ? -1 : 1;
      nextIndex = (index + step + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else if (event.key === "ArrowLeft") {
      const step = isRtl ? 1 : -1;
      nextIndex = (index + step + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = THEME_OPTIONS.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const nextOption = THEME_OPTIONS[nextIndex];
    setTheme(nextOption.value);
    buttonRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={fm.themeAria}
      className="inline-flex h-7 items-center rounded-full bg-secondary p-0.5 text-secondary-foreground"
    >
      {THEME_OPTIONS.map((option, index) => {
        const Icon = option.icon;
        const label = fm[option.labelKey];
        const checked = hydrated && activeTheme === option.value;
        const tabStop = hydrated ? activeTheme === option.value : index === 0;

        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={label}
            title={label}
            tabIndex={tabStop ? 0 : -1}
            onClick={() => setTheme(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "inline-flex size-6 cursor-pointer items-center justify-center rounded-full outline-none transition-colors duration-150 motion-reduce:transition-none",
              "focus-visible:ring-2 focus-visible:ring-ring/50",
              checked
                ? "bg-background text-foreground shadow-xs dark:bg-foreground/15 dark:shadow-none"
                : "text-secondary-foreground/60 hover:text-secondary-foreground",
            )}
          >
            <Icon className="size-3.5" aria-hidden strokeWidth={1.75} />
          </button>
        );
      })}
    </div>
  );
}

export function SiteLocaleSwitcher() {
  const { locale, messages } = useI18n();
  const pathname = usePathname();
  const router = useRouter();

  const handleChange = (nextValue: string) => {
    if (!isSupportedLocale(nextValue) || nextValue === locale) {
      return;
    }
    const search = typeof window !== "undefined" ? window.location.search : "";
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    router.push(switchLocalePath(pathname, nextValue, search, hash));
  };

  return (
    <div className="relative inline-flex h-7 items-center rounded-full bg-secondary text-secondary-foreground/85 transition-colors duration-150 hover:bg-[color-mix(in_oklab,var(--secondary)_96%,black)] hover:text-secondary-foreground focus-within:ring-2 focus-within:ring-ring/50 motion-reduce:transition-none dark:hover:bg-[color-mix(in_oklab,var(--secondary)_92%,white)]">
      <span
        aria-hidden
        className="pointer-events-none inline-flex items-center gap-1.5 pe-2 ps-2.5 font-sans text-xs whitespace-nowrap"
      >
        <Globe className="size-3.5 shrink-0 text-secondary-foreground/60" strokeWidth={1.75} />
        <span>{getLocaleLabel(locale)}</span>
        <ChevronDown
          className="size-3.5 shrink-0 text-secondary-foreground/60"
          strokeWidth={1.75}
        />
      </span>
      <select
        aria-label={messages.footer.languageAria}
        value={locale}
        onChange={(event) => handleChange(event.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 outline-none"
      >
        {SUPPORTED_LOCALES.map((supportedLocale) => (
          <option
            key={supportedLocale}
            value={supportedLocale}
            className="bg-background text-foreground"
          >
            {getLocaleLabel(supportedLocale)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function SiteFooterControls() {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <SiteThemeSwitcher />
      <SiteLocaleSwitcher />
    </div>
  );
}
