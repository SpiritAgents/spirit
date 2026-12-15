/**
 * Strict semver for marketplace entries: `major.minor.patch` only.
 * Pre-release and build metadata are rejected for now (registry CI rule);
 * comparison and update ordering hang off this single parser.
 */

export interface MarketplaceVersion {
  major: number;
  minor: number;
  patch: number;
}

const MARKETPLACE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const STRICT_NON_NEGATIVE_INT_PATTERN = /^(?:0|[1-9]\d*)$/u;

function parseStrictNonNegativeInt(segment: string): number | null {
  if (!STRICT_NON_NEGATIVE_INT_PATTERN.test(segment)) {
    return null;
  }
  const value = Number(segment);
  return Number.isSafeInteger(value) ? value : null;
}

function tryParseMarketplaceVersion(version: string): MarketplaceVersion | null {
  const match = MARKETPLACE_VERSION_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  const major = parseStrictNonNegativeInt(match[1]!);
  const minor = parseStrictNonNegativeInt(match[2]!);
  const patch = parseStrictNonNegativeInt(match[3]!);
  if (major === null || minor === null || patch === null) {
    return null;
  }
  return { major, minor, patch };
}

export function parseMarketplaceVersion(
  version: string,
  fieldName = "version",
): MarketplaceVersion {
  const parsed = tryParseMarketplaceVersion(version);
  if (!parsed) {
    throw new Error(
      `${fieldName} must be a valid semver "major.minor.patch" without pre-release or build metadata, got: ${version}`,
    );
  }
  return parsed;
}

export function isMarketplaceVersionString(version: string): boolean {
  return tryParseMarketplaceVersion(version) !== null;
}

/** Negative when a < b, zero when equal, positive when a > b. */
export function compareMarketplaceVersions(a: MarketplaceVersion, b: MarketplaceVersion): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  return a.patch - b.patch;
}

/** True when `candidate` is strictly newer than `installed` (both strict version strings). */
export function isMarketplaceVersionNewer(candidate: string, installed: string): boolean {
  return (
    compareMarketplaceVersions(
      parseMarketplaceVersion(candidate, "candidate version"),
      parseMarketplaceVersion(installed, "installed version"),
    ) > 0
  );
}

type SemverRangeOperator = "=" | ">" | ">=" | "<" | "<=" | "^" | "~";
type SemverPrimitiveOperator = "=" | ">" | ">=" | "<" | "<=";

interface PartialSemverVersion {
  major: number | null;
  minor: number | null;
  patch: number | null;
}

interface SemverPrimitiveComparator {
  operator: SemverPrimitiveOperator;
  version: MarketplaceVersion;
}

const RANGE_OPERATOR_PREFIX_PATTERN = /^(>=|<=|>|<|=|\^|~)(.*)$/u;
const ZERO_VERSION: MarketplaceVersion = { major: 0, minor: 0, patch: 0 };

function isWildcardSegment(segment: string): boolean {
  return segment === "*" || segment === "x" || segment === "X";
}

function parsePartialSemverVersion(raw: string): PartialSemverVersion | null {
  if (!raw) {
    return null;
  }
  const parts = raw.split(".");
  if (parts.length < 1 || parts.length > 3) {
    return null;
  }

  const [rawMajor, rawMinor, rawPatch] = parts;
  if (isWildcardSegment(rawMajor!)) {
    if (
      (rawMinor !== undefined && !isWildcardSegment(rawMinor)) ||
      (rawPatch !== undefined && !isWildcardSegment(rawPatch))
    ) {
      return null;
    }
    return { major: null, minor: null, patch: null };
  }

  const major = parseStrictNonNegativeInt(rawMajor!);
  if (major === null) {
    return null;
  }
  if (rawMinor === undefined) {
    return { major, minor: null, patch: null };
  }
  if (isWildcardSegment(rawMinor)) {
    if (rawPatch !== undefined && !isWildcardSegment(rawPatch)) {
      return null;
    }
    return { major, minor: null, patch: null };
  }

  const minor = parseStrictNonNegativeInt(rawMinor);
  if (minor === null) {
    return null;
  }
  if (rawPatch === undefined || isWildcardSegment(rawPatch)) {
    return { major, minor, patch: null };
  }

  const patch = parseStrictNonNegativeInt(rawPatch);
  if (patch === null) {
    return null;
  }
  return { major, minor, patch };
}

function expandComparator(
  operator: SemverRangeOperator,
  partial: PartialSemverVersion,
): SemverPrimitiveComparator[] {
  const { major, minor, patch } = partial;

  if (operator === "=") {
    if (major === null) {
      return [{ operator: ">=", version: ZERO_VERSION }];
    }
    if (minor === null) {
      return [
        { operator: ">=", version: { major, minor: 0, patch: 0 } },
        { operator: "<", version: { major: major + 1, minor: 0, patch: 0 } },
      ];
    }
    if (patch === null) {
      return [
        { operator: ">=", version: { major, minor, patch: 0 } },
        { operator: "<", version: { major, minor: minor + 1, patch: 0 } },
      ];
    }
    return [{ operator: "=", version: { major, minor, patch } }];
  }

  if (operator === "^") {
    if (major === null) {
      return [{ operator: ">=", version: ZERO_VERSION }];
    }
    if (minor === null) {
      return [
        { operator: ">=", version: { major, minor: 0, patch: 0 } },
        { operator: "<", version: { major: major + 1, minor: 0, patch: 0 } },
      ];
    }
    if (patch === null) {
      const upper: MarketplaceVersion =
        major > 0
          ? { major: major + 1, minor: 0, patch: 0 }
          : { major: 0, minor: minor + 1, patch: 0 };
      return [
        { operator: ">=", version: { major, minor, patch: 0 } },
        { operator: "<", version: upper },
      ];
    }
    const upper: MarketplaceVersion =
      major > 0
        ? { major: major + 1, minor: 0, patch: 0 }
        : minor > 0
          ? { major: 0, minor: minor + 1, patch: 0 }
          : { major: 0, minor: 0, patch: patch + 1 };
    return [
      { operator: ">=", version: { major, minor, patch } },
      { operator: "<", version: upper },
    ];
  }

  if (operator === "~") {
    if (major === null) {
      return [{ operator: ">=", version: ZERO_VERSION }];
    }
    if (minor === null) {
      return [
        { operator: ">=", version: { major, minor: 0, patch: 0 } },
        { operator: "<", version: { major: major + 1, minor: 0, patch: 0 } },
      ];
    }
    if (patch === null) {
      return [
        { operator: ">=", version: { major, minor, patch: 0 } },
        { operator: "<", version: { major, minor: minor + 1, patch: 0 } },
      ];
    }
    return [
      { operator: ">=", version: { major, minor, patch } },
      { operator: "<", version: { major, minor: minor + 1, patch: 0 } },
    ];
  }

  if (operator === ">=") {
    if (major === null) {
      return [{ operator: ">=", version: ZERO_VERSION }];
    }
    return [{ operator: ">=", version: { major, minor: minor ?? 0, patch: patch ?? 0 } }];
  }

  if (operator === ">") {
    if (major === null) {
      return [{ operator: "<", version: ZERO_VERSION }];
    }
    if (minor === null) {
      return [{ operator: ">=", version: { major: major + 1, minor: 0, patch: 0 } }];
    }
    if (patch === null) {
      return [{ operator: ">=", version: { major, minor: minor + 1, patch: 0 } }];
    }
    return [{ operator: ">", version: { major, minor, patch } }];
  }

  if (operator === "<=") {
    if (major === null) {
      return [{ operator: ">=", version: ZERO_VERSION }];
    }
    if (minor === null) {
      return [{ operator: "<", version: { major: major + 1, minor: 0, patch: 0 } }];
    }
    if (patch === null) {
      return [{ operator: "<", version: { major, minor: minor + 1, patch: 0 } }];
    }
    return [{ operator: "<=", version: { major, minor, patch } }];
  }

  // operator === "<"
  if (major === null) {
    return [{ operator: "<", version: ZERO_VERSION }];
  }
  return [{ operator: "<", version: { major, minor: minor ?? 0, patch: patch ?? 0 } }];
}

function parseComparatorSet(clause: string): SemverPrimitiveComparator[] | null {
  const trimmed = clause.trim();
  if (!trimmed) {
    return null;
  }

  const tokens = trimmed.split(/\s+/u);
  if (tokens.includes("-")) {
    if (tokens.length !== 3 || tokens[1] !== "-") {
      return null;
    }
    const leftToken = tokens[0]!;
    const rightToken = tokens[2]!;
    if (
      RANGE_OPERATOR_PREFIX_PATTERN.test(leftToken) ||
      RANGE_OPERATOR_PREFIX_PATTERN.test(rightToken)
    ) {
      return null;
    }
    const left = parsePartialSemverVersion(leftToken);
    const right = parsePartialSemverVersion(rightToken);
    if (!left || !right) {
      return null;
    }
    return [...expandComparator(">=", left), ...expandComparator("<=", right)];
  }

  const comparators: SemverPrimitiveComparator[] = [];

  for (let index = 0; index < tokens.length;) {
    const token = tokens[index]!;

    const opMatch = RANGE_OPERATOR_PREFIX_PATTERN.exec(token);
    if (opMatch) {
      const operator = opMatch[1] as SemverRangeOperator;
      let rawVersion = opMatch[2]!;
      if (!rawVersion) {
        const nextToken = tokens[index + 1];
        if (!nextToken || RANGE_OPERATOR_PREFIX_PATTERN.test(nextToken)) {
          return null;
        }
        rawVersion = nextToken;
        index += 2;
      } else {
        index += 1;
      }
      const partial = parsePartialSemverVersion(rawVersion);
      if (!partial) {
        return null;
      }
      comparators.push(...expandComparator(operator, partial));
      continue;
    }

    const partial = parsePartialSemverVersion(token);
    if (!partial) {
      return null;
    }
    comparators.push(...expandComparator("=", partial));
    index += 1;
  }

  return comparators.length > 0 ? comparators : null;
}

function parseSemverRange(range: string): SemverPrimitiveComparator[][] | null {
  const trimmed = range.trim();
  if (!trimmed) {
    return null;
  }
  const clauses = trimmed.split("||");
  const parsed: SemverPrimitiveComparator[][] = [];
  for (const clause of clauses) {
    const set = parseComparatorSet(clause);
    if (!set) {
      return null;
    }
    parsed.push(set);
  }
  return parsed;
}

function matchesPrimitiveComparator(
  version: MarketplaceVersion,
  comparator: SemverPrimitiveComparator,
): boolean {
  const cmp = compareMarketplaceVersions(version, comparator.version);
  switch (comparator.operator) {
    case "=":
      return cmp === 0;
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
  }
}

/**
 * Validates an npm-style semver range string over strict `major.minor.patch` versions.
 * Supports exact (`1.2.3`, `=1.2.3`), caret (`^`), tilde (`~`), comparators (`>=`, `>`, `<=`, `<`),
 * wildcards (`*`, `1.x`, `1.2.x`, `1.*`, `1.2.*`), hyphen ranges (`1.0.0 - 2.0.0`),
 * whitespace-AND, and `||`-OR.
 */
export function isValidSemverRange(range: string): boolean {
  return parseSemverRange(range) !== null;
}

/**
 * Returns true when strict `major.minor.patch` `version` satisfies npm-style `range`.
 * Returns false if `version` or `range` is invalid.
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  if (!isMarketplaceVersionString(version)) {
    return false;
  }
  const parsedRange = parseSemverRange(range);
  if (!parsedRange) {
    return false;
  }
  const parsedVersion = parseMarketplaceVersion(version);
  return parsedRange.some((comparatorSet) =>
    comparatorSet.every((comparator) => matchesPrimitiveComparator(parsedVersion, comparator)),
  );
}
