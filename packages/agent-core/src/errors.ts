export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

const MAX_ERROR_MESSAGE_CHARS = 2_000;

/** Request failures are shown and saved in the thread, so they must not carry request payloads. */
export function boundedErrorMessage(message: string): string {
  const omitted = message.length - MAX_ERROR_MESSAGE_CHARS;
  return omitted > 0
    ? `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}… [${omitted} characters omitted]`
    : message;
}
