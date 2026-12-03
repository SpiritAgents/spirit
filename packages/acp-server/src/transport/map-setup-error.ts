import { RequestError } from "@agentclientprotocol/sdk";
import { isProviderContractError } from "@spiritagent/provider";
import {
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";

/** Maps transport/session setup failures to ACP JSON-RPC errors. */
export function mapSessionSetupError(err: unknown): RequestError {
  const message = err instanceof Error ? err.message : String(err);

  if (err instanceof ProviderInstanceUnavailableError) {
    return RequestError.authRequired(
      {
        reason: err.reason,
        instanceId: err.instanceId,
        ...(err.detail !== undefined ? { detail: err.detail } : {}),
      },
      message,
    );
  }

  if (err instanceof ProviderModelNotFoundError) {
    return RequestError.authRequired(
      {
        reason: "model-not-found",
        instanceId: err.instanceId,
        modelName: err.modelName,
      },
      message,
    );
  }

  if (isProviderContractError(err) && err.kind === "auth") {
    return RequestError.authRequired(
      {
        reason: "provider-auth-error",
        ...(err.detail !== undefined ? { detail: err.detail } : {}),
      },
      message,
    );
  }

  if (
    message.includes("Run spirit-acp --setup") ||
    message.includes("Run --setup") ||
    message.includes("No active model configured") ||
    message.includes("No API key found") ||
    message.includes("Provider credentials are not configured")
  ) {
    return RequestError.authRequired(undefined, message);
  }
  return RequestError.internalError(undefined, message);
}
