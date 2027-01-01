export interface LocalizableText {
  message: string;
}

export type ExtensionMessageCatalog = {
  [key: string]: string | ExtensionMessageCatalog;
};

export interface ExtensionLocalization {
  defaultLocale: string;
  messages: Record<string, ExtensionMessageCatalog>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseLocalizableText(value: unknown, fieldName: string): LocalizableText {
  if (!isRecord(value) || typeof value.message !== "string" || !value.message.trim()) {
    throw new Error(`${fieldName} must be a message reference ({ message: "..." }).`);
  }
  if (Object.keys(value).some((key) => key !== "message")) {
    throw new Error(`${fieldName} must contain only the message field.`);
  }
  return { message: value.message.trim() };
}

const PLURAL_SUFFIX_PATTERN = /_(zero|one|two|few|many|other)$/;
const OPEN_ENDED_PLURAL_FORMS = new Set(["few", "many", "other"]);
const COUNT_PLACEHOLDER_PATTERN = /^\{\{\s*count\s*\}\}$/u;

function countTokenOccurrences(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

export function parseExtensionLocalization(
  value: Record<string, unknown>,
  fieldName: string,
): ExtensionLocalization {
  const defaultLocale = value.defaultLocale;
  if (typeof defaultLocale !== "string" || !defaultLocale.trim()) {
    throw new Error(`${fieldName}.defaultLocale must be a non-empty string.`);
  }
  if (!isRecord(value.messages) || Object.keys(value.messages).length === 0) {
    throw new Error(`${fieldName}.messages must contain at least the default locale.`);
  }

  const messages: Record<string, ExtensionMessageCatalog> = {};
  for (const [locale, catalog] of Object.entries(value.messages)) {
    if (!locale.trim()) {
      throw new Error(`${fieldName}.messages contains an empty locale.`);
    }
    messages[locale] = parseMessageCatalog(catalog, `${fieldName}.messages.${locale}`);
  }
  if (!messages[defaultLocale]) {
    throw new Error(`${fieldName}.messages is missing the default locale "${defaultLocale}".`);
  }

  const defaultFlat = flattenMessageCatalog(messages[defaultLocale]!);
  const expectedPlaceholders = Object.fromEntries(
    Object.entries(defaultFlat).map(([key, message]) => [key, messagePlaceholders(message)]),
  );
  const defaultNonPluralKeys: string[] = [];
  const candidatePluralGroups = new Map<string, Set<string>>();

  for (const key of Object.keys(defaultFlat)) {
    const match = key.match(PLURAL_SUFFIX_PATTERN);
    if (!match) {
      defaultNonPluralKeys.push(key);
      continue;
    }
    const base = key.slice(0, -match[0].length);
    if (!base || base.endsWith(".")) {
      defaultNonPluralKeys.push(key);
      continue;
    }
    const forms = candidatePluralGroups.get(base) ?? new Set<string>();
    forms.add(match[1]!);
    candidatePluralGroups.set(base, forms);
  }

  // Only treat a candidate base as a CLDR plural group when defaultLocale has no bare base key
  // and declares an actual plural set (an `_other` form alongside either another plural form
  // or a `{{count}}` placeholder). Otherwise preserve all keys as regular non-plural messages.
  const defaultPluralGroups = new Map<string, Set<string>>();
  for (const [base, forms] of candidatePluralGroups) {
    const otherKey = `${base}_other`;
    const otherHasCount =
      forms.has("other") &&
      (expectedPlaceholders[otherKey] ?? []).some((token) => COUNT_PLACEHOLDER_PATTERN.test(token));
    const isPluralGroup =
      !(base in defaultFlat) && forms.has("other") && (forms.size >= 2 || otherHasCount);
    if (isPluralGroup) {
      defaultPluralGroups.set(base, forms);
    } else {
      for (const form of forms) {
        defaultNonPluralKeys.push(`${base}_${form}`);
      }
    }
  }
  const defaultNonPluralKeySet = new Set(defaultNonPluralKeys);

  // Track per-token multiplicity bounds and open-ended `{{count}}` requirements per plural group.
  const pluralMaxTokenCounts = new Map<string, Map<string, number>>();
  const pluralMinNonCountTokenCounts = new Map<string, Map<string, number>>();
  const pluralRequiredOpenEndedCountTokens = new Map<string, Map<string, number>>();
  for (const [base, forms] of defaultPluralGroups) {
    const formCounts = [...forms].map((form) =>
      countTokenOccurrences(expectedPlaceholders[`${base}_${form}`] ?? []),
    );
    const otherCounts = countTokenOccurrences(expectedPlaceholders[`${base}_other`] ?? []);
    const allTokens = new Set<string>();
    for (const counts of formCounts) {
      for (const token of counts.keys()) {
        allTokens.add(token);
      }
    }

    const maxCounts = new Map<string, number>();
    const minNonCountCounts = new Map<string, number>();
    for (const token of allTokens) {
      let max = 0;
      let min = Number.POSITIVE_INFINITY;
      for (const counts of formCounts) {
        const count = counts.get(token) ?? 0;
        if (count > max) max = count;
        if (count < min) min = count;
      }
      maxCounts.set(token, max);
      if (!COUNT_PLACEHOLDER_PATTERN.test(token) && min > 0) {
        minNonCountCounts.set(token, min);
      }
    }

    const requiredOpenEndedCounts = new Map<string, number>();
    for (const [token, count] of otherCounts) {
      if (COUNT_PLACEHOLDER_PATTERN.test(token) && count > 0) {
        requiredOpenEndedCounts.set(token, count);
      }
    }

    pluralMaxTokenCounts.set(base, maxCounts);
    pluralMinNonCountTokenCounts.set(base, minNonCountCounts);
    pluralRequiredOpenEndedCountTokens.set(base, requiredOpenEndedCounts);
  }

  for (const [locale, catalog] of Object.entries(messages)) {
    const flat = locale === defaultLocale ? defaultFlat : flattenMessageCatalog(catalog);

    if (locale !== defaultLocale) {
      for (const key of defaultNonPluralKeys) {
        if (!(key in flat)) {
          throw new Error(
            `${fieldName}.messages.${locale} must expose the same message keys as "${defaultLocale}".`,
          );
        }
        const expected = expectedPlaceholders[key]!;
        const message = flat[key];
        const actual = typeof message === "string" ? messagePlaceholders(message) : undefined;
        if (
          !actual ||
          actual.length !== expected.length ||
          actual.some((token, i) => token !== expected[i])
        ) {
          throw new Error(
            `${fieldName}.messages.${locale}.${key} must preserve interpolation variables and rich-text tags.`,
          );
        }
      }
    }

    for (const [base, requiredForms] of defaultPluralGroups) {
      if (base in flat) {
        throw new Error(
          `${fieldName}.messages.${locale} must expose the same message keys as "${defaultLocale}".`,
        );
      }
      for (const form of requiredForms) {
        if (!(`${base}_${form}` in flat)) {
          throw new Error(
            `${fieldName}.messages.${locale} must expose the same message keys as "${defaultLocale}".`,
          );
        }
      }
    }

    for (const key of Object.keys(flat)) {
      if (defaultNonPluralKeySet.has(key)) {
        continue;
      }
      const pluralMatch = key.match(PLURAL_SUFFIX_PATTERN);
      if (pluralMatch) {
        const base = key.slice(0, -pluralMatch[0].length);
        const form = pluralMatch[1]!;
        if (!defaultPluralGroups.has(base)) {
          throw new Error(
            `${fieldName}.messages.${locale} must expose the same message keys as "${defaultLocale}".`,
          );
        }
        const maxCounts = pluralMaxTokenCounts.get(base)!;
        const minNonCountCounts = pluralMinNonCountTokenCounts.get(base)!;
        const requiredOpenEndedCounts = pluralRequiredOpenEndedCountTokens.get(base)!;
        const tokens =
          locale === defaultLocale ? expectedPlaceholders[key]! : messagePlaceholders(flat[key]!);
        const actualCounts = countTokenOccurrences(tokens);

        let invalid = false;
        for (const [token, count] of actualCounts) {
          if (count > (maxCounts.get(token) ?? 0)) {
            invalid = true;
            break;
          }
        }
        if (!invalid) {
          for (const [token, minCount] of minNonCountCounts) {
            if ((actualCounts.get(token) ?? 0) < minCount) {
              invalid = true;
              break;
            }
          }
        }
        if (!invalid && OPEN_ENDED_PLURAL_FORMS.has(form)) {
          for (const [token, minCount] of requiredOpenEndedCounts) {
            if ((actualCounts.get(token) ?? 0) < minCount) {
              invalid = true;
              break;
            }
          }
        }
        if (invalid) {
          throw new Error(
            `${fieldName}.messages.${locale}.${key} must preserve interpolation variables and rich-text tags.`,
          );
        }
      } else {
        throw new Error(
          `${fieldName}.messages.${locale} must expose the same message keys as "${defaultLocale}".`,
        );
      }
    }
  }

  return { defaultLocale: defaultLocale.trim(), messages };
}

function parseMessageCatalog(value: unknown, fieldName: string): ExtensionMessageCatalog {
  if (!isRecord(value)) {
    throw new Error(`${fieldName} must be an object.`);
  }
  const catalog: ExtensionMessageCatalog = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      if (!entry.trim()) {
        throw new Error(`${fieldName}.${key} must not be empty.`);
      }
      catalog[key] = entry;
    } else {
      catalog[key] = parseMessageCatalog(entry, `${fieldName}.${key}`);
    }
  }
  return catalog;
}

export function flattenMessageCatalog(
  catalog: ExtensionMessageCatalog,
  prefix = "",
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      result[path] = value;
    } else {
      Object.assign(result, flattenMessageCatalog(value, path));
    }
  }
  return result;
}

export function readExtensionMessage(
  localization: ExtensionLocalization,
  reference: LocalizableText,
  locale: string,
): string {
  const catalog =
    localization.messages[locale] ?? localization.messages[localization.defaultLocale];
  const message = flattenMessageCatalog(catalog!)[reference.message];
  if (message === undefined) {
    throw new Error(`Unknown extension message "${reference.message}" for locale "${locale}".`);
  }
  return message;
}

export function assertExtensionMessageReferences(
  localization: ExtensionLocalization,
  value: unknown,
  fieldName: string,
): void {
  const defaultMessages = flattenMessageCatalog(localization.messages[localization.defaultLocale]!);
  for (const reference of collectMessageReferences(value)) {
    if (!(reference in defaultMessages)) {
      throw new Error(`${fieldName} references unknown message "${reference}".`);
    }
  }
}

function collectMessageReferences(value: unknown, result: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectMessageReferences(entry, result);
    }
  } else if (isRecord(value)) {
    if (typeof value.message === "string" && Object.keys(value).length === 1) {
      result.push(value.message);
      return result;
    }
    for (const entry of Object.values(value)) {
      collectMessageReferences(entry, result);
    }
  }
  return result;
}

function messagePlaceholders(message: string): string[] {
  return [
    ...(message.match(/\{\{\s*[^{}]+\s*\}\}/gu) ?? []),
    ...(message.match(/<\/?[A-Za-z][^>]*>/gu) ?? []),
  ].sort();
}
