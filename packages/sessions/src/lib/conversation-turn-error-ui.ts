import type { MessageAuxSnapshot } from "../types.js";
import i18n from "./i18n-host.js";

export const TURN_ERROR_RETRYING_I18N_KEY = "app.turnErrorRetrying";

export function formatTurnErrorRetryProgress(
  retry: NonNullable<MessageAuxSnapshot["turnErrorRetry"]>,
): string {
  return i18n.t(TURN_ERROR_RETRYING_I18N_KEY, {
    attempt: retry.attempt,
    maxAttempts: retry.maxAttempts,
  });
}
