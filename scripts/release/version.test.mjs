import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isReleaseVersion, parseReleaseVersion } from './version.mjs';
import { mapPrimaryAsset } from './selfhosted-paths.mjs';
import { product } from '@spiritagent/product';

test('selects the release channel and npm tag from the version', () => {
  for (const [version, channel] of [
    ['1.0.0', 'latest'],
    ['1.0.0-alpha.0', 'alpha'],
    ['1.0.0-beta.1', 'beta'],
    ['2.3.4-rc.12', 'rc'],
  ]) {
    assert.equal(isReleaseVersion(version), true);
    assert.deepEqual(parseReleaseVersion(version), {
      version,
      channel,
      prerelease: channel !== 'latest',
      npmTag: channel,
    });
  }
});

test('rejects malformed versions and incomplete prerelease tags', () => {
  for (const version of ['v1.0.0', '1.0.0-beta', '1.0.0-rc', '1.0.0-preview.1', '', undefined]) {
    assert.equal(isReleaseVersion(version), false);
    assert.throws(() => parseReleaseVersion(version));
  }
});

test('mapPrimaryAsset captures prerelease versions in installer names', () => {
  const mapped = mapPrimaryAsset(`${product.name}-Desktop-1.0.0-beta.1-darwin-arm64.dmg`);
  assert.equal(mapped?.version, '1.0.0-beta.1');
  assert.equal(mapped?.os, 'darwin');
  assert.equal(mapped?.arch, 'arm64');

  const stable = mapPrimaryAsset(`${product.name}-Desktop-0.3.3-darwin-arm64.dmg`);
  assert.equal(stable?.version, '0.3.3');

  assert.equal(mapPrimaryAsset(`${product.name}-Desktop-1.0.0-preview.1-darwin-arm64.dmg`), undefined);
});
