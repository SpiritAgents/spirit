/** Max chars accepted for session.create hostUiPromptSection (Desktop Markdown hints). */
export const HOST_UI_PROMPT_SECTION_MAX_CHARS = 4000;

export function normalizeHostUiPromptSection(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > HOST_UI_PROMPT_SECTION_MAX_CHARS) {
    return undefined;
  }
  return trimmed;
}
