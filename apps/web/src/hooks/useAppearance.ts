import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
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

  const syncSystemDarkFromMain = useCallback((dark: boolean) => {
    setSystemDark(dark);
  }, []);

  const applySystemAppearance = useCallback(() => {
    applyAppearanceToDocument("system", {
      onSystemDarkResolved: syncSystemDarkFromMain,
    });
  }, [syncSystemDarkFromMain]);

  const setAppearance = useCallback(
    (next: AppearancePreference) => {
      setStoredAppearance(next);
      setAppearanceState(next);
      if (next === "system") {
        setSystemDark(systemPrefersDark());
      }
      applyAppearanceToDocument(next, {
        onSystemDarkResolved: next === "system" ? syncSystemDarkFromMain : undefined,
      });
    },
    [syncSystemDarkFromMain],
  );

  useEffect(() => {
    if (appearance !== "system") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemChange = () => {
      setSystemDark(mq.matches);
      applySystemAppearance();
    };
    applySystemAppearance();
    mq.addEventListener("change", onSystemChange);
    return () => {
      mq.removeEventListener("change", onSystemChange);
    };
  }, [applySystemAppearance, appearance]);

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
