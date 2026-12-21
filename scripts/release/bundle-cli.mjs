#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import crossSpawn from 'cross-spawn';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { signCliBundle } from './sign-macos.mjs';
import { deployProductionPackage, assertContainedLinks } from './deploy-package.mjs';
import { parseReleaseVersion } from './version.mjs';
import { product, PRODUCT_BUILD_ID } from '@spiritagent/product';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const releaseRoot = path.resolve(readArg('--output-dir') ?? path.join(repoRoot, 'dist', 'release'));
const SHARED_LIB_RE = /\.(?:dylib|so(?:\.\d+)*)$/u;
const WINDOWS_TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Retry transient directory rename errors caused by Windows antivirus scanning
 * freshly extracted executables (e.g. `node.exe`).
 */
export async function renameWithWindowsRetry(
  from,
  to,
  { platform = process.platform, renameFn = rename, delayMs = (attempt) => attempt * 25 } = {},
) {
  const maxAttempts = platform === 'win32' ? 5 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await renameFn(from, to);
      return;
    } catch (error) {
      const code = error?.code;
      if (attempt >= maxAttempts || !code || !WINDOWS_TRANSIENT_RENAME_CODES.has(code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs(attempt)));
    }
  }
}

const targetMap = {
  'x86_64-pc-windows-msvc': {
    packageTarget: 'windows-x64',
    binaryName: 'spirit.exe',
    nodePlatform: 'win',
    nodeArch: 'x64',
    nodeArchiveExt: 'zip',
    archiveExt: 'zip',
  },
  'aarch64-pc-windows-msvc': {
    packageTarget: 'windows-arm64',
    binaryName: 'spirit.exe',
    nodePlatform: 'win',
    nodeArch: 'arm64',
    nodeArchiveExt: 'zip',
    archiveExt: 'zip',
  },
  'x86_64-unknown-linux-gnu': {
    packageTarget: 'linux-x64',
    binaryName: 'spirit',
    nodePlatform: 'linux',
    nodeArch: 'x64',
    nodeArchiveExt: 'tar.gz',
    archiveExt: 'tar.gz',
  },
  'aarch64-unknown-linux-gnu': {
    packageTarget: 'linux-arm64',
    binaryName: 'spirit',
    nodePlatform: 'linux',
    nodeArch: 'arm64',
    nodeArchiveExt: 'tar.gz',
    archiveExt: 'tar.gz',
  },
  'x86_64-apple-darwin': {
    packageTarget: 'darwin-x64',
    binaryName: 'spirit',
    nodePlatform: 'darwin',
    nodeArch: 'x64',
    nodeArchiveExt: 'tar.gz',
    archiveExt: 'tar.gz',
  },
  'aarch64-apple-darwin': {
    packageTarget: 'darwin-arm64',
    binaryName: 'spirit',
    nodePlatform: 'darwin',
    nodeArch: 'arm64',
    nodeArchiveExt: 'tar.gz',
    archiveExt: 'tar.gz',
  },
};

function readArg(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
  return value;
}

function detectHostTarget() {
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  }
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  }
  throw new Error(`Unsupported host platform: ${process.platform}/${process.arch}`);
}

async function pathExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function readJson(relativePath) {
  return JSON.parse(await readFile(path.join(repoRoot, relativePath), 'utf8'));
}

async function downloadFile(url, destination) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Download failed ${response.status}: ${url}`);
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, Buffer.from(await response.arrayBuffer()));
}

async function readNvmrcMajor() {
  const content = await readFile(path.join(repoRoot, '.nvmrc'), 'utf8');
  const spec = content.trim().split('\n')[0].trim().replace(/^v/, '');
  const major = spec.split('.')[0];
  if (!/^\d+$/.test(major)) {
    throw new Error(`.nvmrc must contain a numeric major version, got: ${spec}`);
  }
  return major;
}

async function resolveNodeReleaseVersion() {
  const explicit = readArg('--node-version') ?? process.env.SPIRIT_RELEASE_NODE_VERSION;
  if (explicit) {
    const version = explicit.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid Node runtime version: ${explicit}`);
    return version;
  }
  if (process.argv.includes('--offline')) {
    throw new Error('--offline requires --node-version or SPIRIT_RELEASE_NODE_VERSION');
  }

  const major = process.env.SPIRIT_RELEASE_NODE_MAJOR ?? (await readNvmrcMajor());
  const response = await fetch('https://nodejs.org/dist/index.json');
  if (!response.ok) {
    throw new Error(`Failed to query Node.js ${major}.x versions: ${response.status}`);
  }
  const releases = await response.json();
  const latest = releases.find((item) => item.version?.startsWith(`v${major}.`));
  if (!latest) {
    throw new Error(`No Node.js ${major}.x release found`);
  }
  return latest.version.replace(/^v/, '');
}

function run(command, args, options = {}) {
  const result = crossSpawn.sync(command, args, {
    stdio: 'inherit',
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(' ')}`);
  }
}

function runPowerShell(script) {
  const executable = process.env.PWSH ?? (process.platform === 'win32' ? 'powershell' : 'pwsh');
  run(executable, ['-NoProfile', '-NonInteractive', '-Command', script]);
}

function psSingleQuote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Resolve Windows' built-in System32 `tar.exe` (libarchive bsdtar), avoiding
 * Git-for-Windows GNU `tar` on PATH which cannot handle `.zip` archives.
 */
export function resolveWindowsTarExecutable(env = process.env, exists = existsSync) {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
  const candidate = path.win32.join(systemRoot, 'System32', 'tar.exe');
  return exists(candidate) ? candidate : null;
}

/**
 * Filter a `tar -tf` entry listing down to the minimal runtime files copied by
 * `copyMinimalNodeRuntime`, avoiding extraction of 5,000+ SDK/npm/header files.
 * @param {readonly string[]} entries
 * @param {{ nodeName: string, nodePlatform: string }} options
 * @returns {string[]}
 */
export function selectMinimalNodeArchiveEntries(entries, { nodeName, nodePlatform }) {
  const prefix = `${nodeName}/`;
  const selected = [];
  for (const raw of entries) {
    const member = raw.replace(/\r$/u, '');
    if (!member || member.startsWith('-')) continue;
    const normalized = member.replaceAll('\\', '/').replace(/^\.\//u, '');
    if (!normalized.startsWith(prefix)) continue;
    const relative = normalized.slice(prefix.length);
    if (!relative || relative.endsWith('/')) continue;

    if (relative === 'LICENSE') {
      selected.push(member);
      continue;
    }
    if (nodePlatform === 'win') {
      if (relative === 'node.exe' || (!relative.includes('/') && relative.toLowerCase().endsWith('.dll'))) {
        selected.push(member);
      }
    } else if (relative === 'bin/node') {
      selected.push(member);
    } else if (relative.startsWith('lib/')) {
      const libEntry = relative.slice('lib/'.length);
      if (!libEntry.includes('/') && SHARED_LIB_RE.test(libEntry)) {
        selected.push(member);
      }
    }
  }
  return selected;
}

/**
 * Selectively extract only the Node.js runtime executable, LICENSE, and platform
 * shared libraries from the Node distribution archive via two-step `tar -tf` +
 * exact-member `tar -xf` (portable across BSD tar, GNU tar, and Windows System32 bsdtar).
 */
export function extractNodeRuntimeArchive(
  archivePath,
  destinationDir,
  { nodeName, nodePlatform, archiveExt, platform = process.platform },
) {
  const tarBin = platform === 'win32' ? resolveWindowsTarExecutable() : 'tar';
  if (platform === 'win32' && !tarBin && archiveExt === 'zip') {
    runPowerShell(
      `Expand-Archive -LiteralPath ${psSingleQuote(archivePath)} -DestinationPath ${psSingleQuote(destinationDir)} -Force`,
    );
    return;
  }

  const executable = tarBin ?? 'tar';
  const listed = crossSpawn.sync(executable, ['-tf', archivePath], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (!listed.error && listed.status === 0 && typeof listed.stdout === 'string') {
    const selected = selectMinimalNodeArchiveEntries(listed.stdout.split('\n'), {
      nodeName,
      nodePlatform,
    });
    const expectedBinary = nodePlatform === 'win' ? `${nodeName}/node.exe` : `${nodeName}/bin/node`;
    const hasBinary = selected.some(
      (entry) => entry.replaceAll('\\', '/').replace(/^\.\//u, '') === expectedBinary,
    );
    if (hasBinary) {
      run(executable, ['-xf', archivePath, '-C', destinationDir, ...selected]);
      return;
    }
  }

  run(executable, ['-xf', archivePath, '-C', destinationDir]);
}

export function createArchive(sourceDir, archivePath, archiveExt, { platform = process.platform } = {}) {
  if (platform === 'win32' && archiveExt === 'zip') {
    const windowsTar = resolveWindowsTarExecutable();
    if (windowsTar) {
      run(windowsTar, ['-a', '-cf', archivePath, '-C', path.dirname(sourceDir), path.basename(sourceDir)]);
      return;
    }
    runPowerShell(
      `Compress-Archive -LiteralPath ${psSingleQuote(sourceDir)} -DestinationPath ${psSingleQuote(archivePath)} -Force`,
    );
    return;
  }
  if (archiveExt === 'zip') {
    run('tar', ['-a', '-cf', archivePath, '-C', path.dirname(sourceDir), path.basename(sourceDir)]);
  } else {
    run('tar', ['-czf', archivePath, '-C', path.dirname(sourceDir), path.basename(sourceDir)]);
  }
}

async function ensureNodeRuntime(targetInfo) {
  const localRuntime = readArg('--node-runtime-dir');
  if (localRuntime) {
    const explicitVersion = readArg('--node-version') ?? process.env.SPIRIT_RELEASE_NODE_VERSION;
    if (!explicitVersion) {
      throw new Error('--node-runtime-dir requires an explicit --node-version');
    }
    const root = path.resolve(localRuntime);
    const binary = targetInfo.nodePlatform === 'win' ? 'node.exe' : 'bin/node';
    if (!(await stat(path.join(root, binary))).isFile()) {
      throw new Error(`Local Node runtime has no ${binary}: ${root}`);
    }
    return { root, version: await resolveNodeReleaseVersion() };
  }
  const version = await resolveNodeReleaseVersion();
  const nodeName = `node-v${version}-${targetInfo.nodePlatform}-${targetInfo.nodeArch}`;
  const archiveName = `${nodeName}.${targetInfo.nodeArchiveExt}`;
  const cacheDir = path.join(releaseRoot, '.cache', 'node');
  const archivePath = path.join(cacheDir, archiveName);
  const extractedRoot = path.join(cacheDir, nodeName);
  const expectedBinary = targetInfo.nodePlatform === 'win' ? 'node.exe' : 'bin/node';

  if (!(await pathExists(path.join(extractedRoot, expectedBinary)))) {
    if (!(await pathExists(archivePath))) {
      if (process.argv.includes('--offline')) {
        throw new Error(`Node runtime is not cached: ${archivePath}; provide --node-runtime-dir`);
      }
      const url = `https://nodejs.org/dist/v${version}/${archiveName}`;
      console.log(`Downloading ${url}`);
      await downloadFile(url, archivePath);
    }
    await mkdir(cacheDir, { recursive: true });
    const stagingDir = await mkdtemp(path.join(cacheDir, '.extract-'));
    try {
      extractNodeRuntimeArchive(archivePath, stagingDir, {
        nodeName,
        nodePlatform: targetInfo.nodePlatform,
        archiveExt: targetInfo.nodeArchiveExt,
      });
      await rm(extractedRoot, { recursive: true, force: true });
      await renameWithWindowsRetry(path.join(stagingDir, nodeName), extractedRoot);
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  return { root: extractedRoot, version };
}

/**
 * Copy only the Node.js runtime executable (plus its LICENSE and any top-level
 * platform shared libraries) instead of the entire SDK distribution (`include/`,
 * `lib/node_modules/npm`, `corepack`, `share/man`), saving ~140+ MB and 5,000+ files.
 */
export async function copyMinimalNodeRuntime(sourceRoot, destRoot, nodePlatform) {
  await mkdir(destRoot, { recursive: true });
  const copies = [];
  if (nodePlatform === 'win') {
    copies.push(
      cp(path.join(sourceRoot, 'node.exe'), path.join(destRoot, 'node.exe'), {
        dereference: true,
      }),
    );
    for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll')) {
        copies.push(
          cp(path.join(sourceRoot, entry.name), path.join(destRoot, entry.name), {
            dereference: true,
          }),
        );
      }
    }
  } else {
    await mkdir(path.join(destRoot, 'bin'), { recursive: true });
    copies.push(
      cp(path.join(sourceRoot, 'bin', 'node'), path.join(destRoot, 'bin', 'node'), {
        dereference: true,
      }),
    );
    const libDir = path.join(sourceRoot, 'lib');
    if (await pathExists(libDir)) {
      const libEntries = (await readdir(libDir, { withFileTypes: true })).filter(
        (entry) =>
          (entry.isFile() || entry.isSymbolicLink()) && SHARED_LIB_RE.test(entry.name),
      );
      if (libEntries.length > 0) {
        await mkdir(path.join(destRoot, 'lib'), { recursive: true });
        for (const entry of libEntries) {
          copies.push(
            cp(path.join(libDir, entry.name), path.join(destRoot, 'lib', entry.name), {
              dereference: true,
            }),
          );
        }
      }
    }
  }
  const licensePath = path.join(sourceRoot, 'LICENSE');
  if (await pathExists(licensePath)) {
    copies.push(cp(licensePath, path.join(destRoot, 'LICENSE'), { dereference: true }));
  }
  await Promise.all(copies);
}

async function main() {
  const target = readArg('--target') ?? process.env.SPIRIT_RELEASE_TARGET ?? detectHostTarget();
  const targetInfo = targetMap[target];
  if (!targetInfo) {
    throw new Error(`Unsupported CLI release target: ${target}`);
  }

  const [desktopPackage, agentCorePackage, serverPackage, workbenchPackage, productPackage] =
    await Promise.all([
      readJson('apps/desktop/package.json'),
      readJson('packages/agent-core/package.json'),
      readJson('packages/server/package.json'),
      readJson('packages/workbench/package.json'),
      readJson('packages/product/package.json'),
    ]);
  const version = parseReleaseVersion(
    readArg('--version') ?? process.env.RELEASE_VERSION ?? desktopPackage.version,
  ).version;
  const targetBinaryPath = path.join(repoRoot, 'target', target, 'release', targetInfo.binaryName);
  const hostBinaryPath = path.join(repoRoot, 'target', 'release', targetInfo.binaryName);
  const binaryPath =
    readArg('--binary') ??
    ((await pathExists(targetBinaryPath))
      ? targetBinaryPath
      : target === detectHostTarget()
        ? hostBinaryPath
        : targetBinaryPath);

  if (!(await pathExists(binaryPath))) {
    throw new Error(`CLI release binary not found: ${binaryPath}`);
  }
  if (!(await readFile(binaryPath)).includes(Buffer.from(PRODUCT_BUILD_ID))) {
    throw new Error('CLI binary has a different product build; rebuild it before bundling');
  }

  const bundleName = `${product.name}-CLI-${version}-${targetInfo.packageTarget}`;
  if (/[<>:"/\\|?*\x00-\x1f]/.test(bundleName)) {
    throw new Error(`Product name cannot be used in a cross-platform release filename: ${product.name}`);
  }
  const bundleRoot = path.join(releaseRoot, 'cli', bundleName);
  const runtime = await ensureNodeRuntime(targetInfo);
  for (const input of [path.resolve(binaryPath), runtime.root]) {
    if (input === bundleRoot || input.startsWith(`${bundleRoot}${path.sep}`)) {
      throw new Error(`Release input must be outside the output bundle: ${input}`);
    }
  }
  await rm(bundleRoot, { recursive: true, force: true });
  await mkdir(path.join(bundleRoot, 'bin'), { recursive: true });

  await cp(binaryPath, path.join(bundleRoot, 'bin', targetInfo.binaryName), { dereference: true });
  await copyMinimalNodeRuntime(runtime.root, path.join(bundleRoot, 'node'), targetInfo.nodePlatform);
  const workbenchRoot = path.join(bundleRoot, 'packages', 'workbench');
  await deployProductionPackage({
    packageName: '@spiritagent/workbench',
    destination: workbenchRoot,
    arch: targetInfo.nodeArch,
    platform: targetInfo.nodePlatform === 'win' ? 'win32' : targetInfo.nodePlatform,
    offline: process.argv.includes('--offline') || process.env.npm_config_offline === 'true',
    ignoreScripts: process.argv.includes('--ignore-scripts'),
  });
  const require = createRequire(path.join(workbenchRoot, 'package.json'));
  for (const requiredRelative of ['dist/entry.js']) {
    if (!(await pathExists(path.join(workbenchRoot, requiredRelative)))) {
      throw new Error(
        `Deployed @spiritagent/workbench is missing ${requiredRelative}; build @spiritagent/workbench before bundling`,
      );
    }
  }
  const deployedWebDir = path.dirname(require.resolve('@spiritagent/web/package.json'));
  if (!(await pathExists(path.join(deployedWebDir, 'dist', 'index.html')))) {
    throw new Error(
      'Deployed @spiritagent/web is missing dist/index.html; build @spiritagent/workbench before bundling',
    );
  }
  const deployedProduct = await import(pathToFileURL(require.resolve('@spiritagent/product')).href);
  if (deployedProduct.PRODUCT_BUILD_ID !== PRODUCT_BUILD_ID) {
    throw new Error('Deployed product build does not match the release build');
  }
  await assertContainedLinks(bundleRoot);

  await writeFile(
    path.join(bundleRoot, 'release-manifest.json'),
    `${JSON.stringify(
      {
        name: `${product.name} CLI`,
        product,
        productBuildId: PRODUCT_BUILD_ID,
        version,
        target,
        packageTarget: targetInfo.packageTarget,
        generatedAt: new Date().toISOString(),
        gitSha: process.env.GITHUB_SHA ?? null,
        nodeVersion: runtime.version,
        binary: `bin/${targetInfo.binaryName}`,
        components: {
          cli: version,
          desktop: desktopPackage.version,
          agentCore: agentCorePackage.version,
          server: serverPackage.version,
          workbench: workbenchPackage.version,
          product: productPackage.version,
        },
      },
      null,
      2,
    )}\n`,
  );

  // Must run before createArchive: once the archive is created, signing afterwards only changes the copy outside the archive.
  if (targetInfo.nodePlatform === 'darwin') {
    await signCliBundle(bundleRoot);
  }

  const archivePath = path.join(releaseRoot, `${bundleName}.${targetInfo.archiveExt}`);
  await rm(archivePath, { force: true });
  createArchive(bundleRoot, archivePath, targetInfo.archiveExt);
  console.log(`Created ${archivePath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
