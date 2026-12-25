import { APICallError, DownloadError } from "ai";
import { classifyHttpStatus, ProviderContractError } from "@spiritagent/provider";

export function toXaiGenerationError(
  media: "image" | "video",
  error: unknown,
  signal: AbortSignal,
): ProviderContractError {
  if (error instanceof ProviderContractError) {
    return error;
  }
  if (signal.aborted) {
    return new ProviderContractError(
      {
        kind: "aborted",
        retryable: false,
        message: `SpaceXSI ${media} generation was aborted.`,
      },
      { cause: error },
    );
  }
  if (DownloadError.isInstance(error)) {
    // Download errors may include a signed media URL.
    return new ProviderContractError(
      {
        kind: "network",
        retryable: true,
        message: `SpaceXSI ${media} download failed.`,
      },
      { cause: error },
    );
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    const classified =
      status !== undefined
        ? classifyHttpStatus(status)
        : { kind: "network" as const, retryable: true };
    const body = typeof error.responseBody === "string" ? error.responseBody.trim() : "";
    return new ProviderContractError(
      {
        kind: classified.kind,
        retryable: classified.retryable,
        message:
          body ||
          error.message ||
          `SpaceXSI ${media} generation failed${status !== undefined ? ` with HTTP ${status}` : ""}.`,
        ...(status !== undefined ? { detail: { status } } : {}),
      },
      { cause: error },
    );
  }
  return new ProviderContractError(
    {
      kind: "server",
      retryable: false,
      message: `SpaceXSI ${media} generation failed: ${error instanceof Error ? error.message : String(error)}`,
    },
    { cause: error },
  );
}
