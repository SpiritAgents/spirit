import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copyMinimalNodeRuntime } from './bundle-cli.mjs';

async function writeFixture(root, relPath, content = 'x') {
  const full = path.join(root, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
}

test('copyMinimalNodeRuntime copies only bin/node, LICENSE, and shared libs on Unix, omitting npm/corepack/include/share', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'spirit-cli-node-unix-'));
  try {
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    await writeFixture(src, 'bin/node', 'elf');
    await writeFixture(src, 'bin/npm', 'npm');
    await writeFixture(src, 'bin/corepack', 'cp');
    await writeFixture(src, 'include/node/v8.h', 'h');
    await writeFixture(src, 'lib/node_modules/npm/index.js', 'npm');
    await writeFixture(src, 'lib/libcustom.dylib', 'dylib');
    await writeFixture(src, 'share/man/man1/node.1', 'man');
    await writeFixture(src, 'LICENSE', 'MIT');

    await copyMinimalNodeRuntime(src, dst, 'darwin');

    assert.equal(existsSync(path.join(dst, 'bin/node')), true);
    assert.equal(existsSync(path.join(dst, 'LICENSE')), true);
    assert.equal(existsSync(path.join(dst, 'lib/libcustom.dylib')), true);
    assert.equal(existsSync(path.join(dst, 'bin/npm')), false);
    assert.equal(existsSync(path.join(dst, 'bin/corepack')), false);
    assert.equal(existsSync(path.join(dst, 'include')), false);
    assert.equal(existsSync(path.join(dst, 'lib/node_modules')), false);
    assert.equal(existsSync(path.join(dst, 'share')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('copyMinimalNodeRuntime copies only node.exe, DLLs, and LICENSE on Windows', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'spirit-cli-node-win-'));
  try {
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    await writeFixture(src, 'node.exe', 'pe');
    await writeFixture(src, 'node.dll', 'dll');
    await writeFixture(src, 'npm.cmd', 'npm');
    await writeFixture(src, 'node_modules/npm/index.js', 'npm');
    await writeFixture(src, 'LICENSE', 'MIT');

    await copyMinimalNodeRuntime(src, dst, 'win');

    assert.equal(existsSync(path.join(dst, 'node.exe')), true);
    assert.equal(existsSync(path.join(dst, 'node.dll')), true);
    assert.equal(existsSync(path.join(dst, 'LICENSE')), true);
    assert.equal(existsSync(path.join(dst, 'npm.cmd')), false);
    assert.equal(existsSync(path.join(dst, 'node_modules')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
