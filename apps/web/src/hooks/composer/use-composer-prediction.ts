import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import type { ComposerPrediction as Prediction } from "@spiritagent/api/types";
import type { ComposerPrediction } from "@spiritagent/ui/composer";
import { isIosOrIpadOsNavigator } from "@/lib/desktop-shell";
import { useHostApi } from "@/hooks/useHostApi";

// A pane and its floating composer share dismissal across remounts. No draft
// text or preference is persisted, and other clients keep their own choice.
const dismissed = new Map<string, string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function mobileKeyboard(): boolean {
  return isIosOrIpadOsNavigator() || /Android/i.test(navigator.userAgent);
}

export function useComposerPrediction(
  sessionId: string | undefined,
  eligible: boolean,
  prediction: Prediction | undefined,
): ComposerPrediction | undefined {
  const { api } = useHostApi();
  const { t } = useTranslation();
  const dismissedTurn = useSyncExternalStore(
    subscribe,
    () => sessionId && dismissed.get(sessionId),
    () => undefined,
  );
  const active = eligible && (!prediction || dismissedTurn !== prediction.sourceTurnId);
  useEffect(() => {
    if (!api || !sessionId || !active) return;
    // A closing pane must not cancel another pane or Web client. Release
    // after registration even when the user starts typing during the RPC.
    let release: (() => void) | undefined;
    const hide = () => {
      release?.();
      release = undefined;
    };
    const show = () => {
      if (release) return;
      const consumerId = crypto.getRandomValues(new Uint32Array(4)).join("-");
      const setInterest = (active: boolean) =>
        api.setComposerPredictionInterest({ sessionId, consumerId, active }).catch(() => {});
      let registration = setInterest(true);
      const reconnect = () => {
        registration = registration.then(() => setInterest(true));
      };
      window.addEventListener("online", reconnect);
      release = () => {
        window.removeEventListener("online", reconnect);
        void registration.then(() => setInterest(false));
      };
    };
    show();
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      hide();
    };
  }, [api, sessionId, active]);

  if (!active || !sessionId || !prediction) return undefined;
  return {
    suggestion: prediction.suggestion,
    acceptLabel: t("composer.acceptPrediction"),
    spaceLabel: mobileKeyboard() ? t("composer.spaceKey") : undefined,
    onDismiss() {
      dismissed.set(sessionId, prediction.sourceTurnId);
      for (const listener of listeners) listener();
    },
  };
}
