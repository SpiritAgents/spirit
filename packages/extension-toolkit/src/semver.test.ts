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
});

test("compareMarketplaceVersions orders numerically", () => {
  const v = (raw: string) => parseMarketplaceVersion(raw);
  assert.ok(compareMarketplaceVersions(v("1.0.0"), v("1.0.0")) === 0);
  assert.ok(compareMarketplaceVersions(v("2.0.0"), v("10.0.0")) < 0);
  assert.ok(compareMarketplaceVersions(v("1.10.0"), v("1.9.0")) > 0);
  assert.ok(compareMarketplaceVersions(v("1.0.2"), v("1.0.10")) < 0);
});

test("semver ranges honor inclusive and exclusive boundaries", () => {
  const cases: [string, string[], string[]][] = [
    ["1.2.3", ["1.2.3"], ["1.2.4"]],
    ["= 1.2.3", ["1.2.3"], ["1.2.2"]],
    ["^1.2.3", ["1.2.3", "1.9.9"], ["1.2.2", "2.0.0"]],
    ["^0.2.3", ["0.2.3", "0.2.9"], ["0.2.2", "0.3.0"]],
    ["^0.0.3", ["0.0.3"], ["0.0.2", "0.0.4"]],
    ["^0.0.0", ["0.0.0"], ["0.0.1"]],
    ["^1", ["1.0.0", "1.9.9"], ["2.0.0"]],
    ["^1.2", ["1.2.0", "1.9.0"], ["1.1.9", "2.0.0"]],
    ["^0.2", ["0.2.0", "0.2.9"], ["0.3.0"]],
    ["^0.0", ["0.0.9"], ["0.1.0"]],
    ["^0", ["0.9.9"], ["1.0.0"]],
    ["~1.2.3", ["1.2.3", "1.2.9"], ["1.2.2", "1.3.0"]],
    ["~1.2", ["1.2.0", "1.2.9"], ["1.1.9", "1.3.0"]],
    ["~1", ["1.0.0", "1.9.9"], ["0.9.9", "2.0.0"]],
    [">=1.0.0", ["1.0.0"], ["0.9.9"]],
    [">1.0.0", ["1.0.1"], ["1.0.0"]],
    ["<=2.0.0", ["2.0.0"], ["2.0.1"]],
    ["<2.0.0", ["1.9.9"], ["2.0.0"]],
    ["> 1.x", ["2.0.0"], ["1.9.9"]],
    ["<= 1.2.x", ["1.2.9"], ["1.3.0"]],
    ["*", ["0.0.0", "9.9.9"], []],
    ["1.x", ["1.0.0", "1.9.5"], ["2.0.0"]],
    ["1.2.x", ["1.2.0", "1.2.9"], ["1.3.0"]],
    ["1.*", ["1.5.0"], ["2.0.0"]],
    ["1.2.*", ["1.2.7"], ["1.3.0"]],
    ["1.0.0 - 2.0.0", ["1.0.0", "1.5.0", "2.0.0"], ["0.9.9", "2.0.1"]],
    ["1.0 - 2.3", ["2.3.9"], ["2.4.0"]],
    ["1 - 2", ["2.9.9"], ["3.0.0"]],
    [">=1.0.0 <2.0.0", ["1.0.0"], ["2.0.0", "0.9.9"]],
    [">= 1.0.0 < 2.0.0", ["1.9.9"], []],
    ["^1.0.0 || ^2.0.0", ["1.5.0", "2.3.0"], ["3.0.0"]],
    ["^1.0.0 || >=0.4.0 <0.6.0", ["0.5.0"], []],
    ["1.0.0 - 2.0.0 || 3.0.0 - 4.0.0", ["3.0.0"], ["2.5.0"]],
  ];
  for (const [range, matches, misses] of cases) {
    for (const version of matches)
      assert.equal(satisfiesSemverRange(version, range), true, version + " in " + range);
    for (const version of misses)
      assert.equal(satisfiesSemverRange(version, range), false, version + " outside " + range);
  }
});

test("malformed ranges and invalid versions cannot match", () => {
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

  assert.equal(satisfiesSemverRange("1.0", "^1.0.0"), false);
  assert.equal(satisfiesSemverRange("1.0.0-alpha", "*"), false);
  assert.equal(satisfiesSemverRange("not-a-version", "*"), false);
});
