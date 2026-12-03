import { WELL_KNOWN_CASING_OVERRIDES } from "./well-known-casing.js";

const ID_DISPLAY_TITLE_SEPARATOR_PATTERN = /[-:/_@]/g;
const PURE_DIGIT_TOKEN_PATTERN = /^\d+$/;

function mergeConsecutiveNumericVersionSegments(tokens: string[]): string[] {
  const merged: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const current = tokens[index];
    const next = tokens[index + 1];
    if (
      current &&
      next &&
      PURE_DIGIT_TOKEN_PATTERN.test(current) &&
      PURE_DIGIT_TOKEN_PATTERN.test(next)
    ) {
      merged.push(`${current}.${next}`);
      index += 1;
      continue;
    }
    if (!current) {
      continue;
    }
    merged.push(current);
  }
  return merged;
}

function applyCasingOverrides(
  tokens: string[],
  casingOverrides: Readonly<Record<string, string>> | undefined,
): string[] {
  const keyLengths = casingOverrides
    ? [...new Set(Object.keys(casingOverrides).map((key) => key.split(" ").length))].sort(
        (a, b) => b - a,
      )
    : [];
  const result: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    let override: string | undefined;
    let overrideLength = 0;
    if (casingOverrides) {
      for (const length of keyLengths) {
        if (index + length > tokens.length) {
          continue;
        }
        const candidate =
          casingOverrides[
            tokens
              .slice(index, index + length)
              .join(" ")
              .toLowerCase()
          ];
        if (candidate) {
          override = candidate;
          overrideLength = length;
          break;
        }
      }
    }
    if (override) {
      result.push(override);
      index += overrideLength - 1;
      continue;
    }
    const word = tokens[index];
    if (!word) {
      continue;
    }
    result.push(word.charAt(0).toUpperCase() + word.slice(1));
  }
  return result;
}

export interface FormatTitleFromIdOptions {
  casingOverrides?: Readonly<Record<string, string>>;
}

/** Format an id into a display title: `-`/`:`/`/`/`_`/`@` → space, adjacent numeric segments merged into a dotted version, each word capitalized. */
export function formatTitleFromId(id: string, options?: FormatTitleFromIdOptions): string {
  const normalized = id
    .trim()
    .replace(ID_DISPLAY_TITLE_SEPARATOR_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) {
    return id;
  }

  const tokens = normalized.split(" ").filter((token) => token.length > 0);
  const casedTokens = applyCasingOverrides(tokens, options?.casingOverrides);
  const versionAwareTokens = mergeConsecutiveNumericVersionSegments(casedTokens);
  return versionAwareTokens.join(" ");
}

export function resolveModelDisplayTitle(input: {
  modelId: string;
  catalogDisplayName?: string | null;
  preserveRawIdWithoutCatalogDisplayName?: boolean;
}): string {
  const catalogDisplayName = input.catalogDisplayName?.trim();
  if (catalogDisplayName) {
    return catalogDisplayName;
  }
  if (input.preserveRawIdWithoutCatalogDisplayName) {
    return input.modelId;
  }
  return formatTitleFromId(input.modelId, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES });
}

export function buildFormattedDisplayTitlesFromIds(ids: readonly string[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const id of ids) {
    const formatted = formatTitleFromId(id, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES });
    if (formatted !== id) {
      titles[id] = formatted;
    }
  }
  return titles;
}

export { WELL_KNOWN_CASING_OVERRIDES };
