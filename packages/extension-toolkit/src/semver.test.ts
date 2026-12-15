import assert from "node:assert/strict";
import { test } from "vitest";

import {
  compareMarketplaceVersions,
  isMarketplaceVersionString,
  isValidSemverRange,
  parseMarketplaceVersion,
  satisfiesSemverRange,
} from "./semver.js";

test("parseMarketplaceVersion accepts strict major.minor.patch and rejects malformed or pre-release", () => {
  assert.deepEqual(parseMarketplaceVersion("1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseMarketplaceVersion(" 10.20.30 "), { major: 10, minor: 20, patch: 30 });
  for (const value of [
    "",
    "1",
    "1.0",
    "1.0.0.0",
    "v1.0.0",
    "1.01.0",
    "1.0.0-alpha",
    "1.0.0+build",
    "^1.0.0",
    "9007199254740993.0.0",
    "1.9007199254740993.0",
    "1.0.9007199254740993",
    "999999999999999999999999999999.0.0",
  ]) {
    assert.throws(() => parseMarketplaceVersion(value), /without pre-release/, value);
    assert.equal(isMarketplaceVersionString(value), false, value);
  }
  assert.equal(isMarketplaceVersionString("1.0.0"), true);
  assert.equal(isMarketplaceVersionString(`${Number.MAX_SAFE_INTEGER}.0.0`), true);
  assert.equal(
    satisfiesSemverRange(`${Number.MAX_SAFE_INTEGER}.0.0`, `${Number.MAX_SAFE_INTEGER}.0.0`),
    true,
  );
  assert.equal(isMarketplaceVersionString("1.0.0-beta"), false);
});

test("compareMarketplaceVersions orders numerically", () => {
  const v = (raw: string) => parseMarketplaceVersion(raw);
  assert.ok(compareMarketplaceVersions(v("1.0.0"), v("1.0.0")) === 0);
  assert.ok(compareMarketplaceVersions(v("2.0.0"), v("10.0.0")) < 0);
  assert.ok(compareMarketplaceVersions(v("1.10.0"), v("1.9.0")) > 0);
  assert.ok(compareMarketplaceVersions(v("1.0.2"), v("1.0.10")) < 0);
});

test("satisfiesSemverRange handles exact versions", () => {
  assert.equal(satisfiesSemverRange("1.2.3", "1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.2.3", "=1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.2.3", "= 1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.2.4", "1.2.3"), false);
  assert.equal(satisfiesSemverRange("1.2.2", "=1.2.3"), false);
});

test("satisfiesSemverRange handles caret ranges including 0.x and 0.0.x and partials", () => {
  // ^1.2.3 => >=1.2.3 <2.0.0
  assert.equal(satisfiesSemverRange("1.2.2", "^1.2.3"), false);
  assert.equal(satisfiesSemverRange("1.2.3", "^1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.9.9", "^1.2.3"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "^1.2.3"), false);

  // ^0.2.3 => >=0.2.3 <0.3.0
  assert.equal(satisfiesSemverRange("0.2.2", "^0.2.3"), false);
  assert.equal(satisfiesSemverRange("0.2.3", "^0.2.3"), true);
  assert.equal(satisfiesSemverRange("0.2.9", "^0.2.3"), true);
  assert.equal(satisfiesSemverRange("0.3.0", "^0.2.3"), false);

  // ^0.0.3 => >=0.0.3 <0.0.4
  assert.equal(satisfiesSemverRange("0.0.2", "^0.0.3"), false);
  assert.equal(satisfiesSemverRange("0.0.3", "^0.0.3"), true);
  assert.equal(satisfiesSemverRange("0.0.4", "^0.0.3"), false);
  assert.equal(satisfiesSemverRange("0.0.0", "^0.0.0"), true);
  assert.equal(satisfiesSemverRange("0.0.1", "^0.0.0"), false);

  // Partial carets: ^1, ^1.2, ^0.2, ^0.0, ^0
  assert.equal(satisfiesSemverRange("1.0.0", "^1"), true);
  assert.equal(satisfiesSemverRange("1.9.9", "^1"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "^1"), false);
  assert.equal(satisfiesSemverRange("1.1.9", "^1.2"), false);
  assert.equal(satisfiesSemverRange("1.2.0", "^1.2"), true);
  assert.equal(satisfiesSemverRange("1.9.0", "^1.2"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "^1.2"), false);
  assert.equal(satisfiesSemverRange("0.2.0", "^0.2"), true);
  assert.equal(satisfiesSemverRange("0.2.9", "^0.2"), true);
  assert.equal(satisfiesSemverRange("0.3.0", "^0.2"), false);
  assert.equal(satisfiesSemverRange("0.0.9", "^0.0"), true);
  assert.equal(satisfiesSemverRange("0.1.0", "^0.0"), false);
  assert.equal(satisfiesSemverRange("0.9.9", "^0"), true);
  assert.equal(satisfiesSemverRange("1.0.0", "^0"), false);
});

test("satisfiesSemverRange handles tilde ranges", () => {
  // ~1.2.3 => >=1.2.3 <1.3.0
  assert.equal(satisfiesSemverRange("1.2.2", "~1.2.3"), false);
  assert.equal(satisfiesSemverRange("1.2.3", "~1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.2.9", "~1.2.3"), true);
  assert.equal(satisfiesSemverRange("1.3.0", "~1.2.3"), false);

  // ~1.2 => >=1.2.0 <1.3.0
  assert.equal(satisfiesSemverRange("1.1.9", "~1.2"), false);
  assert.equal(satisfiesSemverRange("1.2.0", "~1.2"), true);
  assert.equal(satisfiesSemverRange("1.2.9", "~1.2"), true);
  assert.equal(satisfiesSemverRange("1.3.0", "~1.2"), false);

  // ~1 => >=1.0.0 <2.0.0
  assert.equal(satisfiesSemverRange("0.9.9", "~1"), false);
  assert.equal(satisfiesSemverRange("1.0.0", "~1"), true);
  assert.equal(satisfiesSemverRange("1.9.9", "~1"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "~1"), false);
});

test("satisfiesSemverRange handles comparators, wildcards, hyphen ranges, AND, and OR", () => {
  // Comparators
  assert.equal(satisfiesSemverRange("1.0.0", ">=1.0.0"), true);
  assert.equal(satisfiesSemverRange("0.9.9", ">=1.0.0"), false);
  assert.equal(satisfiesSemverRange("1.0.1", ">1.0.0"), true);
  assert.equal(satisfiesSemverRange("1.0.0", ">1.0.0"), false);
  assert.equal(satisfiesSemverRange("2.0.0", "<=2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.0.1", "<=2.0.0"), false);
  assert.equal(satisfiesSemverRange("1.9.9", "<2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "<2.0.0"), false);
  assert.equal(satisfiesSemverRange("2.0.0", "> 1.x"), true);
  assert.equal(satisfiesSemverRange("1.9.9", "> 1.x"), false);
  assert.equal(satisfiesSemverRange("1.2.9", "<= 1.2.x"), true);
  assert.equal(satisfiesSemverRange("1.3.0", "<= 1.2.x"), false);

  // Wildcards
  assert.equal(satisfiesSemverRange("0.0.0", "*"), true);
  assert.equal(satisfiesSemverRange("9.9.9", "*"), true);
  assert.equal(satisfiesSemverRange("1.0.0", "1.x"), true);
  assert.equal(satisfiesSemverRange("1.9.5", "1.x"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "1.x"), false);
  assert.equal(satisfiesSemverRange("1.2.0", "1.2.x"), true);
  assert.equal(satisfiesSemverRange("1.2.9", "1.2.x"), true);
  assert.equal(satisfiesSemverRange("1.3.0", "1.2.x"), false);
  assert.equal(satisfiesSemverRange("1.5.0", "1.*"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "1.*"), false);
  assert.equal(satisfiesSemverRange("1.2.7", "1.2.*"), true);
  assert.equal(satisfiesSemverRange("1.3.0", "1.2.*"), false);

  // Hyphen ranges
  assert.equal(satisfiesSemverRange("0.9.9", "1.0.0 - 2.0.0"), false);
  assert.equal(satisfiesSemverRange("1.0.0", "1.0.0 - 2.0.0"), true);
  assert.equal(satisfiesSemverRange("1.5.0", "1.0.0 - 2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.0.0", "1.0.0 - 2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.0.1", "1.0.0 - 2.0.0"), false);
  assert.equal(satisfiesSemverRange("2.3.9", "1.0 - 2.3"), true);
  assert.equal(satisfiesSemverRange("2.4.0", "1.0 - 2.3"), false);
  assert.equal(satisfiesSemverRange("2.9.9", "1 - 2"), true);
  assert.equal(satisfiesSemverRange("3.0.0", "1 - 2"), false);

  // Whitespace-AND
  assert.equal(satisfiesSemverRange("1.0.0", ">=1.0.0 <2.0.0"), true);
  assert.equal(satisfiesSemverRange("1.9.9", ">= 1.0.0 < 2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.0.0", ">=1.0.0 <2.0.0"), false);
  assert.equal(satisfiesSemverRange("0.9.9", ">=1.0.0 <2.0.0"), false);

  // ||-OR
  assert.equal(satisfiesSemverRange("1.5.0", "^1.0.0 || ^2.0.0"), true);
  assert.equal(satisfiesSemverRange("2.3.0", "^1.0.0 || ^2.0.0"), true);
  assert.equal(satisfiesSemverRange("3.0.0", "^1.0.0 || ^2.0.0"), false);
  assert.equal(satisfiesSemverRange("0.5.0", "^1.0.0 || >=0.4.0 <0.6.0"), true);
});

test("isValidSemverRange rejects malformed ranges and satisfiesSemverRange returns false on invalid inputs", () => {
  for (const valid of [
    "1.2.3",
    "=1.2.3",
    "^1.2.3",
    "^0.2.3",
    "^0.0.3",
    "^1",
    "^1.2",
    "~1.2.3",
    "~1.2",
    "~1",
    ">=1.0.0",
    ">1.0.0",
    "<=2.0.0",
    "<2.0.0",
    "*",
    "1.x",
    "1.2.x",
    "1.*",
    "1.2.*",
    "1.0.0 - 2.0.0",
    "1.0.0 - 2.0.0 || 3.0.0 - 4.0.0",
    ">=1.0.0 <2.0.0",
    "^1.0.0 || ^2.0.0",
  ]) {
    assert.equal(isValidSemverRange(valid), true, `expected valid range: ${valid}`);
  }

  for (const invalid of [
    "",
    "   ",
    "||",
    "^1.0.0 ||",
    "|| ^1.0.0",
    "^1.0.0 || || ^2.0.0",
    "^1.0.0 | ^2.0.0",
    "v1.0.0",
    "1.0.0-alpha",
    "1.0.0+build",
    "1.01.0",
    "1.2.3.4",
    "1.x.2",
    "*.1.0",
    ">=",
    "==1.0.0",
    ">>1.0.0",
    ">=1.0.0 - 2.0.0",
    "1.0.0 - >=2.0.0",
    "1.0.0 - 2.0.0 - 3.0.0",
    "1.0.0 - 2.0.0 <1.5.0",
    ">=1.2.0 1.0.0 - 2.0.0",
    "1.0.0 - 2.0.0 1.5.0 - 3.0.0",
    "9007199254740993.0.0",
    "1.0.0 -",
    "- 2.0.0",
    "latest",
    "abc",
  ]) {
    assert.equal(isValidSemverRange(invalid), false, `expected invalid range: ${invalid}`);
    assert.equal(satisfiesSemverRange("1.0.0", invalid), false, `expected false for: ${invalid}`);
  }

  // Invalid candidate versions return false without throwing.
  assert.equal(satisfiesSemverRange("1.0", "^1.0.0"), false);
  assert.equal(satisfiesSemverRange("1.0.0-alpha", "*"), false);
  assert.equal(satisfiesSemverRange("not-a-version", "*"), false);
});
