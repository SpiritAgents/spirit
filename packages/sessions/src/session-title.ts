export const SESSION_TITLE_MAX_LENGTH = 40;
export const SESSION_TITLE_FALLBACK_SEED = "New conversation";

function truncateSessionTitle(title: string, maxLength: number): string {
  // Count Unicode code points, as JSON Schema does, without slicing a surrogate pair.
  let length = 0;
  let end = 0;
  for (const character of title) {
    if (length === maxLength) {
      return `${title.slice(0, end)}…`;
    }
    length += 1;
    end += character.length;
  }
  return title;
}

export function normalizeGeneratedSessionTitle(raw: string, fallback: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed) {
    return fallback;
  }

  const withoutQuotes = collapsed.replace(/^["'「『]+|["'」』]+$/g, "").trim();
  if (!withoutQuotes) {
    return fallback;
  }

  return truncateSessionTitle(withoutQuotes, SESSION_TITLE_MAX_LENGTH);
}

export function deriveSessionTitleFallbackSeed(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return SESSION_TITLE_FALLBACK_SEED;
  }
  return truncateSessionTitle(trimmed, 28);
}
