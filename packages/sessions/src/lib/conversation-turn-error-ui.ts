import type { MessageAuxSnapshot } from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";

export const TURN_ERROR_RETRYING_I18N_KEY = "app.turnErrorRetrying";

export function formatTurnErrorRetryProgress(
  retry: NonNullable<MessageAuxSnapshot["turnErrorRetry"]>,
): string {
  return i18n.t(TURN_ERROR_RETRYING_I18N_KEY, {
    attempt: retry.attempt,
    maxAttempts: retry.maxAttempts,
  });
}
