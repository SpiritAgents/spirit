import { createContext, useContext, useMemo, type ReactNode } from "react";

export type AppNavigationHistoryContextValue = {
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => boolean;
  goForward: () => boolean;
};

const NOOP_NAVIGATION_HISTORY: AppNavigationHistoryContextValue = {
  canGoBack: false,
  canGoForward: false,
  goBack: () => false,
  goForward: () => false,
};

const AppNavigationHistoryContext =
  createContext<AppNavigationHistoryContextValue>(NOOP_NAVIGATION_HISTORY);

export type AppNavigationHistoryProviderProps = AppNavigationHistoryContextValue & {
  children: ReactNode;
};

export function AppNavigationHistoryProvider({
  canGoBack,
  canGoForward,
  goBack,
  goForward,
  children,
}: AppNavigationHistoryProviderProps) {
  const value = useMemo<AppNavigationHistoryContextValue>(
    () => ({
      canGoBack,
      canGoForward,
      goBack,
      goForward,
    }),
    [canGoBack, canGoForward, goBack, goForward],
  );

  return (
    <AppNavigationHistoryContext.Provider value={value}>
      {children}
    </AppNavigationHistoryContext.Provider>
  );
}

export function useAppNavigationHistory(): AppNavigationHistoryContextValue {
  return useContext(AppNavigationHistoryContext);
}
