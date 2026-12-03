const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /\bcontext_length_exceeded\b/i,
  /\bcontext_window_exceeded\b/i,
  /\bmaximum\s+context\s+length\b/i,
  /\bcontext\s+length\b.*\b(?:exceed(?:s|ed)?|limit|maximum|too\s+long|greater\s+than)\b/i,
  /\b(?:exceed(?:s|ed)?|over|beyond)\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?context\s+(?:length|window|limit)\b/i,
  /\bcontext\s+(?:window|limit)\s+(?:exceeded|limit)\b/i,
  /\breduce\s+the\s+length\s+of\s+the\s+messages\b/i,
  /\bprompt\s+(?:is\s+)?too\s+long\b/i,
  /\binput\s+(?:is\s+)?too\s+long\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model'?s?\s+)?maximum\s+number\s+of\s+tokens\b/i,
  /\btoo\s+many\s+(?:input\s+|prompt\s+)?tokens\b/i,
  /\b(?:input|prompt)\s+token(?:s|\s+count)?\b.*\bexceed(?:s|ed)?\b/i,
  /\b(?:input|prompt|context)\s+token\s+limit\b/i,
  /\brequest\s+payload\s+size\s+exceeds\b/i,
];

/**
 * Classifies provider error strings that indicate the request exceeded the model's context or
 * prompt-size limit so the runtime can compact history and retry.
 */
export function isContextOverflowErrorMessage(error: string): boolean {
  const trimmed = error.trim();
  if (!trimmed) {
    return false;
  }

  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(trimmed));
}
