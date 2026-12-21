import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  copyMinimalNodeRuntime,
  extractNodeRuntimeArchive,
  renameWithWindowsRetry,
  resolveWindowsTarExecutable,
  selectMinimalNodeArchiveEntries,
} from './bundle-cli.mjs';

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

test('selectMinimalNodeArchiveEntries filters Unix and Windows archive listings safely', () => {
  const unixEntries = [
    'node-v26.13.0-linux-x64/',
    'node-v26.13.0-linux-x64/bin/node',
    'node-v26.13.0-linux-x64/bin/npm',
    'node-v26.13.0-linux-x64/LICENSE',
    'node-v26.13.0-linux-x64/lib/libnode.so.127',
    'node-v26.13.0-linux-x64/lib/nested/skip.so',
    'node-v26.13.0-linux-x64/lib/node_modules/npm/index.js',
    'node-v26.13.0-linux-x64/include/node/v8.h',
    '-dangerous-flag',
  ];
  assert.deepEqual(
    selectMinimalNodeArchiveEntries(unixEntries, {
      nodeName: 'node-v26.13.0-linux-x64',
      nodePlatform: 'linux',
    }),
    [
      'node-v26.13.0-linux-x64/bin/node',
      'node-v26.13.0-linux-x64/LICENSE',
      'node-v26.13.0-linux-x64/lib/libnode.so.127',
    ],
  );

  const winEntries = [
    'node-v26.13.0-win-x64\\node.exe\r',
    'node-v26.13.0-win-x64\\node.dll\r',
    'node-v26.13.0-win-x64\\LICENSE\r',
    'node-v26.13.0-win-x64\\npm.cmd\r',
    'node-v26.13.0-win-x64\\node_modules\\npm\\nested.dll\r',
  ];
  assert.deepEqual(
    selectMinimalNodeArchiveEntries(winEntries, {
      nodeName: 'node-v26.13.0-win-x64',
      nodePlatform: 'win',
    }),
    [
      'node-v26.13.0-win-x64\\node.exe',
      'node-v26.13.0-win-x64\\node.dll',
      'node-v26.13.0-win-x64\\LICENSE',
    ],
  );
});

test('resolveWindowsTarExecutable prefers System32 tar.exe and returns null when absent', () => {
  assert.equal(
    resolveWindowsTarExecutable({ SystemRoot: 'C:\\Windows' }, (p) => p === 'C:\\Windows\\System32\\tar.exe'),
    'C:\\Windows\\System32\\tar.exe',
  );
  assert.equal(resolveWindowsTarExecutable({ SystemRoot: 'C:\\Windows' }, () => false), null);
});

test('extractNodeRuntimeArchive extracts only minimal runtime files from a tar.gz archive', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'spirit-cli-extract-'));
  try {
    const nodeName = 'node-v26.13.0-darwin-arm64';
    const srcRoot = path.join(root, 'src');
    const nodeRoot = path.join(srcRoot, nodeName);
    await writeFixture(nodeRoot, 'bin/node', 'binary');
    await writeFixture(nodeRoot, 'bin/npm', 'npm');
    await writeFixture(nodeRoot, 'LICENSE', 'MIT');
    await writeFixture(nodeRoot, 'lib/libcustom.dylib', 'dylib');
    await writeFixture(nodeRoot, 'lib/node_modules/npm/index.js', 'npm-js');
    await writeFixture(nodeRoot, 'include/node/v8.h', 'header');

    const archivePath = path.join(root, `${nodeName}.tar.gz`);
    const created = spawnSync('tar', ['-czf', archivePath, '-C', srcRoot, nodeName], { stdio: 'pipe' });
    assert.equal(created.status, 0);

    const outDir = path.join(root, 'out');
    await mkdir(outDir, { recursive: true });
    extractNodeRuntimeArchive(archivePath, outDir, {
      nodeName,
      nodePlatform: 'darwin',
      archiveExt: 'tar.gz',
    });

    assert.equal(existsSync(path.join(outDir, nodeName, 'bin/node')), true);
    assert.equal(existsSync(path.join(outDir, nodeName, 'LICENSE')), true);
    assert.equal(existsSync(path.join(outDir, nodeName, 'lib/libcustom.dylib')), true);
    assert.equal(existsSync(path.join(outDir, nodeName, 'bin/npm')), false);
    assert.equal(existsSync(path.join(outDir, nodeName, 'lib/node_modules')), false);
    assert.equal(existsSync(path.join(outDir, nodeName, 'include')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('renameWithWindowsRetry retries transient EPERM/EBUSY errors on win32 and fails immediately on non-win32', async () => {
  let attempts = 0;
  await renameWithWindowsRetry('a', 'b', {
    platform: 'win32',
    delayMs: () => 1,
    renameFn: async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('locked');
        err.code = attempts === 1 ? 'EPERM' : 'EBUSY';
        throw err;
      }
    },
  });
  assert.equal(attempts, 3);

  let posixAttempts = 0;
  await assert.rejects(
    () =>
      renameWithWindowsRetry('a', 'b', {
        platform: 'linux',
        delayMs: () => 1,
        renameFn: async () => {
          posixAttempts += 1;
          const err = new Error('locked');
          err.code = 'EBUSY';
          throw err;
        },
      }),
    /locked/,
  );
  assert.equal(posixAttempts, 1);
});
