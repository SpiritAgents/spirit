import { RequestError } from "@agentclientprotocol/sdk";
import { isProviderContractError } from "@spiritagent/provider";
import { ServerRpcError } from "@spiritagent/server/client";

/** Maps transport/session setup failures to ACP JSON-RPC errors. */
export function mapSessionSetupError(err: unknown): RequestError {
  const message = err instanceof Error ? err.message : String(err);

  if (err instanceof ServerRpcError && err.providerError) {
    const providerError = err.providerError;
    if (providerError.name === "ProviderInstanceUnavailableError") {
      return RequestError.authRequired(
        {
          reason: providerError.reason ?? "activation-failed",
          ...(providerError.instanceId !== undefined
            ? { instanceId: providerError.instanceId }
            : {}),
          ...(providerError.detail !== undefined ? { detail: providerError.detail } : {}),
        },
        message,
      );
    }
    if (providerError.name === "ProviderModelNotFoundError") {
      return RequestError.authRequired(
        {
          reason: "model-not-found",
          ...(providerError.instanceId !== undefined
            ? { instanceId: providerError.instanceId }
            : {}),
          ...(providerError.modelName !== undefined ? { modelName: providerError.modelName } : {}),
        },
        message,
      );
    }
    if (providerError.name === "ProviderContractError" && providerError.kind === "auth") {
      return RequestError.authRequired(
        {
          reason: "provider-auth-error",
          ...(providerError.detail !== undefined ? { detail: providerError.detail } : {}),
        },
        message,
      );
    }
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
