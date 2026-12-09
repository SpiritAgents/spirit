#!/usr/bin/env node
/**
 * Fail if iOS `.xcstrings` localization values for unspaced CJK locales
 * (`zh-Hans`, `zh-Hant`, `ja`) contain manual ASCII spaces between CJK
 * characters and Latin letters, digits, or format specifiers (`%@`, `%lld`, ...).
 *
 * iOS applies native typographic spacing at CJK/Latin/digit boundaries, so
 * manual ASCII spaces should not be inserted in UI copy. Only `stringUnit.value`
 * fields inside `.xcstrings` are inspected; developer comments (`comment` in
 * `.xcstrings` and all `.swift` source comments) are intentionally untouched.
 *
 * Usage:
 *   node scripts/check-ios-cjk-spacing.mjs            # scan tracked apps/ios .xcstrings
 *   node scripts/check-ios-cjk-spacing.mjs --staged   # scan staged index blobs
 *   node scripts/check-ios-cjk-spacing.mjs --fix      # strip offending spaces in place
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CJK = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]";
const FORMAT_SPECIFIER =
  "%(?:\\d+\\$)?[-+#0]*(?:\\d+)?(?:\\.\\d+)?(?:hh?|ll?|q|L|z|t|j)?[@a-zA-Z]";
const NON_CJK = `(?:${FORMAT_SPECIFIER}|[\\p{Script=Latin}\\p{Number}])`;

const CJK_BEFORE_NON_CJK = new RegExp(`(${CJK})[ \\t]+(${NON_CJK})`, "gu");
const NON_CJK_BEFORE_CJK = new RegExp(`(${NON_CJK})[ \\t]+(${CJK})`, "gu");

export function isUnspacedCjkLocale(locale) {
  const normalized = String(locale).toLowerCase();
  return (
    normalized === "ja" ||
    normalized.startsWith("ja-") ||
    normalized === "zh" ||
    normalized.startsWith("zh-")
  );
}

/**
 * Strip manual ASCII spaces between unspaced CJK characters and adjacent
 * Latin letters, digits, or printf/Swift format specifiers.
 */
export function stripManualCjkSpaces(value) {
  let current = value;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = current
      .replace(CJK_BEFORE_NON_CJK, "$1$2")
      .replace(NON_CJK_BEFORE_CJK, "$1$2");
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

function walkLocalizationNode(node, pathPrefix, visit) {
  if (!node || typeof node !== "object") {
    return;
  }
  if (node.stringUnit && typeof node.stringUnit.value === "string") {
    visit(node.stringUnit, pathPrefix);
  }
  if (node.variations && typeof node.variations === "object") {
    for (const [variationKind, variants] of Object.entries(node.variations)) {
      if (!variants || typeof variants !== "object") {
        continue;
      }
      for (const [variantKey, variantNode] of Object.entries(variants)) {
        walkLocalizationNode(variantNode, `${pathPrefix}.${variationKind}.${variantKey}`, visit);
      }
    }
  }
}

/**
 * Inspect a parsed `.xcstrings` catalog and return all manual CJK spacing
 * violations. When `mutate` is true, strips offending spaces in place.
 */
export function checkXcstringsCatalog(catalog, relpath = "<memory>", { mutate = false } = {}) {
  const violations = [];
  const strings = catalog?.strings;
  if (!strings || typeof strings !== "object") {
    return violations;
  }

  for (const [key, entry] of Object.entries(strings)) {
    const localizations = entry?.localizations;
    if (!localizations || typeof localizations !== "object") {
      continue;
    }
    for (const [locale, localizationNode] of Object.entries(localizations)) {
      if (!isUnspacedCjkLocale(locale)) {
        continue;
      }
      walkLocalizationNode(localizationNode, locale, (stringUnit, localePath) => {
        const original = stringUnit.value;
        const suggested = stripManualCjkSpaces(original);
        if (suggested !== original) {
          violations.push({
            file: relpath,
            key,
            locale: localePath,
            value: original,
            suggested,
          });
          if (mutate) {
            stringUnit.value = suggested;
          }
        }
      });
    }
  }

  return violations;
}

/** Format JSON with Xcode's `.xcstrings` convention (`"key" : value`, 2-space indent). */
export function formatXcstringsJson(catalog) {
  const raw = JSON.stringify(catalog, null, 2);
  const withXcodeColons = raw.replace(/^([ ]*"(?:\\.|[^"\\])*"): /gm, "$1 : ");
  return `${withXcodeColons}\n`;
}

function repoRoot() {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || "git rev-parse failed");
  }
  return result.stdout.trim();
}

function isIosXcstrings(relpath) {
  const normalized = relpath.split(path.sep).join("/");
  return normalized.startsWith("apps/ios/") && normalized.endsWith(".xcstrings");
}

function listFiles(root, staged) {
  const args = staged
    ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]
    : ["ls-files", "-z"];
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "buffer" });
  if (result.status !== 0) {
    throw new Error(result.stderr?.toString("utf8") || "git file listing failed");
  }
  return result.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .filter(isIosXcstrings);
}

function readTargetText(root, relpath, staged) {
  if (staged) {
    const result = spawnSync("git", ["-C", root, "show", `:${relpath}`], { encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`git show :${relpath} failed: ${result.stderr}`);
    }
    return result.stdout;
  }
  return fs.readFileSync(path.join(root, relpath), "utf8");
}

function main(argv) {
  const args = new Set(argv);
  const staged = args.has("--staged");
  const fix = args.has("--fix");

  if (staged && fix) {
    console.error("check-ios-cjk-spacing: --staged and --fix cannot be combined");
    return 1;
  }

  const root = repoRoot();
  const files = listFiles(root, staged);
  const allViolations = [];

  for (const relpath of files) {
    const raw = readTargetText(root, relpath, staged);
    let catalog;
    try {
      catalog = JSON.parse(raw);
    } catch (error) {
      console.error(
        `check-ios-cjk-spacing: invalid JSON in ${relpath}: ${error instanceof Error ? error.message : error}`,
      );
      return 1;
    }

    const violations = checkXcstringsCatalog(catalog, relpath, { mutate: fix });
    if (fix && violations.length > 0) {
      fs.writeFileSync(path.join(root, relpath), formatXcstringsJson(catalog), "utf8");
    }
    allViolations.push(...violations);
  }

  if (allViolations.length === 0) {
    return 0;
  }

  if (fix) {
    console.log(`Fixed ${allViolations.length} manual CJK space(s) in iOS .xcstrings.`);
    return 0;
  }

  for (const hit of allViolations) {
    console.error(
      `${hit.file}: key="${hit.key}" locale="${hit.locale}"\n  ${JSON.stringify(hit.value)} -> ${JSON.stringify(hit.suggested)}`,
    );
  }
  console.error(
    "\niOS applies native kerning between CJK and Latin/digit/format tokens; do not insert manual ASCII spaces in zh-Hans/zh-Hant/ja .xcstrings values.\nRun `node scripts/check-ios-cjk-spacing.mjs --fix` to strip them automatically.",
  );
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
