import assert from "node:assert/strict";
import { test } from "vitest";

import {
  computeWorkspaceFileReferenceSuggestions,
  deriveWorkspaceDirectoryPathsFromFiles,
  isWorkspaceReferenceDirectoryPath,
  mergeRecentIntoSuggestions,
  normalizeWorkspaceReferenceDirectoryPath,
  WORKSPACE_REFERENCE_DIRECTORY_SUFFIX,
} from "./workspace-file-reference-query.js";

/**
 * Unoptimized reference implementation mirroring the pre-optimization full-sort semantics
 * so tests can assert exact ranking and tie-breaking parity across arbitrary inputs.
 */
function referenceSubsequenceScore(
  needleChars: readonly string[],
  haystack: string,
): number | undefined {
  let needleIndex = 0;
  let haystackIndex = 0;
  let firstMatch: number | undefined;
  let lastMatch = 0;
  let consecutiveBonus = 0;
  let previousMatch: number | undefined;

  for (const haystackChar of haystack) {
    if (needleIndex >= needleChars.length) {
      break;
    }
    if (haystackChar === needleChars[needleIndex]) {
      firstMatch ??= haystackIndex;
      if (previousMatch !== undefined && haystackIndex === previousMatch + 1) {
        consecutiveBonus += 12;
      }
      previousMatch = haystackIndex;
      lastMatch = haystackIndex;
      needleIndex += 1;
    }
    haystackIndex += 1;
  }

  if (needleIndex < needleChars.length || firstMatch === undefined) {
    return undefined;
  }

  return 1_000 - (lastMatch - firstMatch) - firstMatch + consecutiveBonus;
}

function referenceComputeSuggestions(
  query: string,
  files: readonly string[],
  options?: { includeDirectories?: boolean },
): string[] {
  const needle = query.replace(/^@/u, "").trim().toLowerCase();
  const needleChars = Array.from(needle);
  const includeDirectories = options?.includeDirectories !== false;

  const dirSet = new Set<string>();
  for (const file of files) {
    const segments = file.split("/").filter((segment) => segment.length > 0);
    for (let index = 1; index < segments.length; index += 1) {
      dirSet.add(`${segments.slice(0, index).join("/")}${WORKSPACE_REFERENCE_DIRECTORY_SUFFIX}`);
    }
  }

  const allPaths = includeDirectories ? [...Array.from(dirSet), ...files] : [...files];
  const scored: Array<{
    score: number;
    path: string;
    isDirectory: boolean;
    basenameLength: number;
    pathLength: number;
  }> = [];

  for (const path of allPaths) {
    const normalizedPath = path.replace(/\/+$/u, "");
    const basename = normalizedPath.split("/").at(-1) ?? normalizedPath;
    const isDirectory = isWorkspaceReferenceDirectoryPath(path);
    const pathLower = normalizedPath.toLowerCase();
    const basenameLower = basename.toLowerCase();
    const basenameLength = Array.from(basename).length;
    const pathLength = Array.from(normalizedPath).length;

    let score: number | undefined;
    if (!needle) {
      score = isDirectory ? 1 : 0;
    } else if (basenameLower === needle) {
      score = isDirectory ? 10_100 : 10_000;
    } else if (pathLower === needle) {
      score = 9_700;
    } else if (basenameLower.startsWith(needle)) {
      score = 9_400 - basenameLength;
    } else if (pathLower.endsWith(needle)) {
      score = 9_100 - pathLength;
    } else {
      const basenamePosition = basenameLower.indexOf(needle);
      if (basenamePosition >= 0) {
        score = 8_600 - basenamePosition * 10;
      } else {
        const pathPosition = pathLower.indexOf(needle);
        if (pathPosition >= 0) {
          score = 8_100 - pathPosition;
        } else {
          const basenameSubsequence = referenceSubsequenceScore(needleChars, basenameLower);
          if (basenameSubsequence !== undefined) {
            score = 7_000 + basenameSubsequence;
          } else {
            const pathSubsequence = referenceSubsequenceScore(needleChars, pathLower);
            if (pathSubsequence !== undefined) {
              score = 6_000 + pathSubsequence;
            }
          }
        }
      }
    }

    if (score !== undefined) {
      scored.push({ score, path, isDirectory, basenameLength, pathLength });
    }
  }

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      Number(right.isDirectory) - Number(left.isDirectory) ||
      left.basenameLength - right.basenameLength ||
      left.pathLength - right.pathLength ||
      left.path.localeCompare(right.path),
  );

  return scored.slice(0, 128).map((item) => item.path);
}

test("deriveWorkspaceDirectoryPathsFromFiles matches segment normalization on canonical and edge-case paths", () => {
  const inputs = [
    "README.md",
    "src/a/b/c.ts",
    "src/a/b/d.ts",
    "src/a/other.ts",
    "/leading/slash/file.ts",
    "/single-leading.ts",
    "repeated//slashes///file.ts",
    "trailing/dir/",
    "trailing/multi///",
    "/",
    "///",
    "",
  ];

  const derived = deriveWorkspaceDirectoryPathsFromFiles(inputs).sort();
  assert.deepEqual(derived, [
    "leading/",
    "leading/slash/",
    "repeated/",
    "repeated/slashes/",
    "src/",
    "src/a/",
    "src/a/b/",
    "trailing/",
  ]);
  assert.equal(normalizeWorkspaceReferenceDirectoryPath("src/a///"), "src/a");
  assert.equal(normalizeWorkspaceReferenceDirectoryPath("src/a"), "src/a");
  assert.equal(normalizeWorkspaceReferenceDirectoryPath("///"), "");
});

test("computeWorkspaceFileReferenceSuggestions preserves exact ranking across ASCII, mixed-case, punctuation, and >128 ties", () => {
  const files: string[] = [];
  const punctuation = ["-", "_", ".", ""];
  for (let index = 0; index < 260; index += 1) {
    const pad = String(index).padStart(3, "0");
    const sep = punctuation[index % punctuation.length]!;
    const upper = index % 3 === 0 ? "A" : "a";
    files.push(`packages/pkg${sep}${pad}/src/${upper}item${sep}${pad}.ts`);
  }
  // Add exact-length tie cluster across mixed case and punctuation right around the 128 cutoff.
  for (let index = 0; index < 160; index += 1) {
    const tag = String(index).padStart(3, "0");
    files.push(`tie/${index % 2 === 0 ? "Item" : "item"}_${tag}.ts`);
    files.push(`tie/${index % 2 === 0 ? "Item" : "item"}-${tag}.ts`);
  }
  files.push("src", "src/src", "apps/src/index.ts", "packages/src/main.ts", "direct-dir/");

  const queries = [
    "@",
    "@a",
    "@src",
    "@item",
    "@item_",
    "@p0ts",
    "@pkgsi0",
    "@direct-dir",
    "@nonexistent-xyz",
  ];

  for (const query of queries) {
    assert.deepEqual(
      computeWorkspaceFileReferenceSuggestions(query, files),
      referenceComputeSuggestions(query, files),
      `Mismatch with directories for query ${query}`,
    );
    assert.deepEqual(
      computeWorkspaceFileReferenceSuggestions(query, files, { includeDirectories: false }),
      referenceComputeSuggestions(query, files, { includeDirectories: false }),
      `Mismatch without directories for query ${query}`,
    );
  }
});

test("computeWorkspaceFileReferenceSuggestions preserves exact Unicode, astral emoji, and long-query ranking", () => {
  const longSegment = "alpha_beta_gamma_delta_epsilon_zeta_eta_theta_iota_kappa_lambda_mu";
  const files = [
    "docs/中文/指南.md",
    "docs/中文/组件-demo.tsx",
    "docs/café/résumé.md",
    "docs/cafe/resume.md",
    "docs/🚀/launch-🎉-notes.md",
    "docs/🚀/launch-notes.md",
    "docs/İstanbul/Σigma.ts",
    "src/ascii-only.ts",
    "src/ASCII-ONLY.ts",
    `deep/${longSegment}.ts`,
    `deep/x_${longSegment}_tail.ts`,
    `deep/${longSegment.split("").join("-")}.ts`,
  ];

  // Fill past 128 entries so bounded heap eviction and tail score-band pruning are exercised.
  for (let index = 0; index < 150; index += 1) {
    files.push(`filler/dir-${index % 20}/entry-${String(index).padStart(3, "0")}.ts`);
  }

  const queries = [
    "@",
    "@组件",
    "@中组d",
    "@🚀🎉",
    "@launch-notes",
    "@café",
    "@résumé",
    "@i",
    "@σ",
    `@${longSegment}`,
    `@${longSegment.slice(0, 62)}`,
  ];

  for (const query of queries) {
    assert.deepEqual(
      computeWorkspaceFileReferenceSuggestions(query, files),
      referenceComputeSuggestions(query, files),
      `Unicode/long-query mismatch for ${query}`,
    );
  }
});

test("basename matches use folded offsets and original character lengths for ranking", () => {
  const files = [
    "İ/part.ts",
    "a/Part.ts",
    "İ/İtem.ts",
    "i/Item.ts",
    "İ/🚀/p-a-r-t.ts",
    "İ/🚀/pa-rt.ts",
    "🚀/part.ts",
    "🚀/📁/part.ts",
    "🚀/part/",
    "α/Σ.ts",
    "part.ts",
  ];
  for (const query of ["@", "@part", "@part.ts", "@rt", "@prt", "@i", "@İ", "@🚀rt", "@σ"]) {
    assert.deepEqual(
      computeWorkspaceFileReferenceSuggestions(query, files),
      referenceComputeSuggestions(query, files),
    );
  }
});

test("long subsequences can outrank a full heap of prefix matches", () => {
  const half = "a".repeat(75);
  const needle = half + half;
  const files = Array.from({ length: 128 }, (_, i) => `${i}/${needle}.ts`);
  files.push(`later/${half}-${half}.ts`);
  const options = { includeDirectories: false };
  assert.deepEqual(
    computeWorkspaceFileReferenceSuggestions(needle, files, options),
    referenceComputeSuggestions(needle, files, options),
  );
});

test("queries with several words match them in any order and rank whole phrases first", () => {
  const files = [
    "src/dialog/quick-picker.ts",
    "docs/quick notes.md",
    "notes/quick.md",
    "src/quick.ts",
  ];
  const search = (query: string) =>
    computeWorkspaceFileReferenceSuggestions(query, files, { includeDirectories: false });

  assert.deepEqual(search("@picker quick"), ["src/dialog/quick-picker.ts"]);
  assert.deepEqual(search("@quick dialog"), ["src/dialog/quick-picker.ts"]);
  assert.deepEqual(search("@quick notes"), ["docs/quick notes.md", "notes/quick.md"]);
  assert.deepEqual(search("@quick unrelated"), []);
  assert.deepEqual(mergeRecentIntoSuggestions("@picker quick", files, ["/tmp/quick-picker.md"]), [
    "/tmp/quick-picker.md",
    "src/dialog/quick-picker.ts",
  ]);
});

test("computeWorkspaceFileReferenceSuggestions reuses WeakMap prepared index on identical array references", () => {
  const backingFiles = ["src/a.ts", "src/b.ts", "packages/api/index.ts"];
  let elementReads = 0;
  const proxiedFiles = new Proxy(backingFiles, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^\d+$/u.test(property)) {
        elementReads += 1;
      }
      return Reflect.get(target, property, receiver);
    },
  });

  const first = computeWorkspaceFileReferenceSuggestions("@a", proxiedFiles);
  assert.ok(first.includes("src/a.ts"));
  assert.ok(elementReads > 0, "Expected cold index build to read array elements");

  elementReads = 0;
  const second = computeWorkspaceFileReferenceSuggestions("@index", proxiedFiles);
  assert.deepEqual(second, ["packages/api/index.ts"]);
  assert.equal(elementReads, 0, "Expected warm WeakMap hit to avoid rereading source array");
});

test("computeWorkspaceFileReferenceSuggestions preserves stable input order on localeCompare === 0 ties below and across the 128 cutoff", () => {
  // Below 128 cutoff: Angstrom sign (\u212B) and Latin A-ring (\u00C5) compare 0 under localeCompare.
  const smallFiles = ["z/zzz.ts", "a/\u212B.ts", "a/\u00C5.ts", "b/bbb.ts", "a/aaa.ts"];
  assert.deepEqual(
    computeWorkspaceFileReferenceSuggestions("@", smallFiles, { includeDirectories: false }),
    referenceComputeSuggestions("@", smallFiles, { includeDirectories: false }),
  );

  // Across the 128 cutoff: 127 higher-ranked paths + two localeCompare === 0 ties competing for slot 128.
  const boundaryFiles: string[] = [];
  for (let index = 0; index < 127; index += 1) {
    boundaryFiles.push(`a/f${String(index).padStart(3, "0")}.ts`);
  }
  boundaryFiles.push("z/foo\u00ADbar.ts", "z/foobar\u00AD.ts", "z/zzzzzzzz.ts");

  assert.deepEqual(
    computeWorkspaceFileReferenceSuggestions("@", boundaryFiles, { includeDirectories: false }),
    referenceComputeSuggestions("@", boundaryFiles, { includeDirectories: false }),
  );
});

test("mergeRecentIntoSuggestions respects limit bounds, fractional/NaN/Infinity/negative limits, and stable tie order", () => {
  const index = Array.from(
    { length: 200 },
    (_, itemIndex) => `src/item-${String(itemIndex).padStart(3, "0")}.ts`,
  );
  const recent = ["src/item-199.ts", "src/custom-recent.ts"];

  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: 0 }), []);
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: 0.5 }), []);
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: -0.5 }), []);
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: Number.NaN }), []);
  assert.deepEqual(
    mergeRecentIntoSuggestions("@item", index, recent, { limit: Number.NEGATIVE_INFINITY }),
    [],
  );
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: 1 }), [
    "src/item-199.ts",
  ]);
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: 2.5 }), [
    "src/item-199.ts",
    "src/item-000.ts",
  ]);
  assert.deepEqual(mergeRecentIntoSuggestions("@item", index, recent, { limit: 4 }), [
    "src/item-199.ts",
    "src/item-000.ts",
    "src/item-001.ts",
    "src/item-002.ts",
  ]);

  const smallIndex = ["src/a.ts", "src/b.ts", "src/c.ts"];
  assert.deepEqual(mergeRecentIntoSuggestions("@", smallIndex, [], { limit: -1 }), [
    "src/a.ts",
    "src/b.ts",
  ]);
  assert.deepEqual(
    mergeRecentIntoSuggestions("@", smallIndex, [], { limit: Number.POSITIVE_INFINITY }),
    ["src/a.ts", "src/b.ts", "src/c.ts"],
  );

  // Stable order on distinct-lowercase localeCompare === 0 ties inside mergeRecentIntoSuggestions.
  const tieIndex = ["z/zzzzzzzz.ts", "a/foo\u00ADbar.ts", "a/foobar\u00AD.ts", "b/bbbbbbbb.ts"];
  assert.deepEqual(mergeRecentIntoSuggestions("@", tieIndex, [], { limit: 2 }), [
    "a/foo\u00ADbar.ts",
    "a/foobar\u00AD.ts",
  ]);
  assert.deepEqual(mergeRecentIntoSuggestions("@", tieIndex, [], { limit: 1 }), [
    "a/foo\u00ADbar.ts",
  ]);
});
