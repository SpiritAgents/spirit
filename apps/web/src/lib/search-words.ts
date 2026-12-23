export function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

export function searchWords(query: string): string[] {
  return normalizeSearchText(query).split(/\s+/).filter(Boolean);
}

/** Matches words in any order. `normalizedText` comes from `normalizeSearchText`. */
export function matchesSearchWords(normalizedText: string, words: readonly string[]): boolean {
  return words.every((word) => normalizedText.includes(word));
}
