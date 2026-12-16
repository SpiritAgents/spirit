import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  applyAppearanceToDocument,
  getStoredAppearance,
  setStoredAppearance,
  systemPrefersDark,
  type AppearancePreference,
} from "@/lib/appearance";

export type AppearanceContextValue = {
  appearance: AppearancePreference;
  setAppearance: (next: AppearancePreference) => void;
  resolvedDark: boolean;
};

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

/**
 * setAppearance lives in its own context: a constant reference, so components subscribing to it do not re-render on appearance value changes.
 * The App top level only needs the setter; the appearance value is subscribed by the small components that actually consume it,
 * avoiding a synchronous full re-render of the whole App tree (including the invisibly mounted app-body during OOBE) on appearance switch.
 */
const AppearanceSetterContext = createContext<((next: AppearancePreference) => void) | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearanceState] = useState<AppearancePreference>(() =>
    getStoredAppearance(),
  );
  const [systemDark, setSystemDark] = useState(() => systemPrefersDark());

  const setAppearance = useCallback((next: AppearancePreference) => {
    setStoredAppearance(next);
    setAppearanceState(next);
    if (next === "system") {
      setSystemDark(systemPrefersDark());
    }
  }, []);

  useLayoutEffect(() => {
    let cancelled = false;
    const onSystemDarkResolved =
      appearance === "system"
        ? (dark: boolean) => {
            if (!cancelled) {
              setSystemDark(dark);
            }
          }
        : undefined;

    applyAppearanceToDocument(appearance, { onSystemDarkResolved });

    if (appearance !== "system") {
      return () => {
        cancelled = true;
      };
    }

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      setSystemDark(mq.matches);
      applyAppearanceToDocument("system", { onSystemDarkResolved });
    };
    mq.addEventListener("change", onSystemChange);
    return () => {
      cancelled = true;
      mq.removeEventListener("change", onSystemChange);
    };
  }, [appearance]);

  const resolvedDark = appearance === "dark" ? true : appearance === "light" ? false : systemDark;

  const value = useMemo(
    () => ({ appearance, setAppearance, resolvedDark }),
    [appearance, setAppearance, resolvedDark],
  );

  return createElement(
    AppearanceSetterContext.Provider,
    { value: setAppearance },
    createElement(AppearanceContext.Provider, { value }, children),
  );
}

export function useAppearance(): AppearanceContextValue {
  const value = useContext(AppearanceContext);
  if (!value) {
    throw new Error("useAppearance must be used within AppearanceProvider");
  }
  return value;
}

/** Subscribe only to setAppearance (constant reference); the component does not re-render on appearance value changes. */
export function useAppearanceSetter(): (next: AppearancePreference) => void {
  const setter = useContext(AppearanceSetterContext);
  if (!setter) {
    throw new Error("useAppearanceSetter must be used within AppearanceProvider");
  }
  return setter;
}
