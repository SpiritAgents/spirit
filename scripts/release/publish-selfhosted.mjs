#!/usr/bin/env node
import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_PRIMARY_ASSET_COUNT,
  mapPrimaryAsset,
  objectKeyFor,
  publicUrlFor,
} from './selfhosted-paths.mjs';
import { parseReleaseVersion } from './version.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const R2_REGION = 'auto';
const R2_SERVICE = 's3';
export const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const DEFAULT_UPLOAD_CONCURRENCY = 4;
const DEFAULT_COPY_CONCURRENCY = 6;

function readArg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function usage() {
  console.error(
    [
      'Usage: node scripts/release/publish-selfhosted.mjs --input <dir> --version <X.Y.Z[-alpha.N|-beta.N|-rc.N]>',
      'Env: SPIRIT_CLOUDFLARE_ACCOUNT_ID, SPIRIT_CLOUDFLARE_ACCESS_KEY_ID,',
      '     SPIRIT_CLOUDFLARE_SECRET_ACCESS_KEY, SPIRIT_CLOUDFLARE_BUCKET_NAME',
    ].join('\n'),
  );
}

async function collectFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'approval') {
        continue;
      }
      files.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

async function runWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return;
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!failed && nextIndex < items.length) {
        const current = nextIndex;
        nextIndex += 1;
        try {
          await worker(items[current], current);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
}

/**
 * RFC 3986 URI encoding required by AWS SigV4 (encodes `! ' ( ) *` in addition to `encodeURIComponent`).
 * @param {string} segment
 */
export function encodeS3PathSegment(segment) {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * @param {string} objectKey
 */
export function encodeS3Key(objectKey) {
  return objectKey
    .split('/')
    .map((segment) => encodeS3PathSegment(segment))
    .join('/');
}

/**
 * @param {import('node:crypto').BinaryLike | NodeJS.ArrayBufferView} data
 */
function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Stream SHA-256 digest without buffering whole installers in memory.
 * @param {string} filePath
 * @returns {Promise<{ payloadHash: string, bytesRead: number }>}
 */
export async function sha256File(filePath) {
  const hash = createHash('sha256');
  let bytesRead = 0;
  for await (const chunk of createReadStream(filePath)) {
    bytesRead += chunk.length;
    hash.update(chunk);
  }
  return { payloadHash: hash.digest('hex'), bytesRead };
}

/**
 * @param {import('node:crypto').BinaryLike | NodeJS.ArrayBufferView} key
 * @param {import('node:crypto').BinaryLike | NodeJS.ArrayBufferView} data
 */
function hmacSha256(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

/**
 * @param {string} secretAccessKey
 * @param {string} dateStamp
 * @param {string} region
 * @param {string} service
 */
function deriveSigningKey(secretAccessKey, dateStamp, region, service) {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

/**
 * Compute AWS SigV4 Authorization header for an R2 S3-compatible request.
 * @param {{
 *   method: string,
 *   canonicalUri: string,
 *   signedHeaderMap: Record<string, string>,
 *   payloadHash: string,
 *   accessKeyId: string,
 *   secretAccessKey: string,
 *   amzDate: string,
 * }} params
 */
export function signS3Request({
  method,
  canonicalUri,
  signedHeaderMap,
  payloadHash,
  accessKeyId,
  secretAccessKey,
  amzDate,
}) {
  const dateStamp = amzDate.slice(0, 8);
  const signedHeaderNames = Object.keys(signedHeaderMap).sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${signedHeaderMap[name]}\n`)
    .join('');
  const signedHeaders = signedHeaderNames.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signature = createHmac(
    'sha256',
    deriveSigningKey(secretAccessKey, dateStamp, R2_REGION, R2_SERVICE),
  )
    .update(stringToSign)
    .digest('hex');

  return [
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}`,
    `SignedHeaders=${signedHeaders}`,
    `Signature=${signature}`,
  ].join(', ');
}

function resolveEndpoint(accountId, endpointOrigin) {
  if (endpointOrigin) {
    const parsed = new URL(endpointOrigin);
    return { origin: parsed.origin, host: parsed.host };
  }
  const host = `${accountId}.r2.cloudflarestorage.com`;
  return { origin: `https://${host}`, host };
}

/**
 * R2 S3-compatible PutObject (single-part up to 5 GiB; avoids Cloudflare REST 300 MB limit).
 * Streams from `filePath` when supplied so large installers are never buffered in RAM.
 * @param {{
 *   accountId: string,
 *   bucketName: string,
 *   accessKeyId: string,
 *   secretAccessKey: string,
 *   objectKey: string,
 *   filePath?: string,
 *   body?: Buffer,
 *   endpointOrigin?: string,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function uploadObject({
  accountId,
  bucketName,
  accessKeyId,
  secretAccessKey,
  objectKey,
  filePath,
  body,
  endpointOrigin,
  fetchImpl = fetch,
}) {
  const { origin, host } = resolveEndpoint(accountId, endpointOrigin);
  const canonicalUri = `/${encodeS3PathSegment(bucketName)}/${encodeS3Key(objectKey)}`;
  const url = `${origin}${canonicalUri}`;

  let contentLength;
  let payloadHash;
  let requestBody;
  /** @type {Record<string, unknown>} */
  const fetchExtra = {};

  if (filePath) {
    const fileSize = (await stat(filePath)).size;
    const hashed = await sha256File(filePath);
    if (hashed.bytesRead !== fileSize) {
      throw new Error(`Size mismatch reading ${filePath}`);
    }
    contentLength = fileSize;
    payloadHash = hashed.payloadHash;
    requestBody = Readable.toWeb(createReadStream(filePath));
    fetchExtra.duplex = 'half';
  } else if (body) {
    contentLength = body.length;
    payloadHash = sha256Hex(body);
    requestBody = body;
  } else {
    throw new Error('uploadObject requires either filePath or body');
  }

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const signedHeaderMap = {
    'content-length': String(contentLength),
    'content-type': 'application/octet-stream',
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const authorization = signS3Request({
    method: 'PUT',
    canonicalUri,
    signedHeaderMap,
    payloadHash,
    accessKeyId,
    secretAccessKey,
    amzDate,
  });

  // Node fetch forbids setting Host; it is included in the signature only.
  const response = await fetchImpl(url, {
    method: 'PUT',
    headers: {
      'Content-Length': signedHeaderMap['content-length'],
      'Content-Type': signedHeaderMap['content-type'],
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    body: requestBody,
    ...fetchExtra,
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(
      `Upload failed for ${publicUrlFor(objectKey)}: HTTP ${response.status} ${detail}`,
    );
  }
  await response.body?.cancel();
}

/**
 * R2 S3-compatible server-side CopyObject so `latest` aliases reuse the already-uploaded
 * versioned object without re-uploading installer payloads over the network.
 * @param {{
 *   accountId: string,
 *   bucketName: string,
 *   accessKeyId: string,
 *   secretAccessKey: string,
 *   sourceKey: string,
 *   destinationKey: string,
 *   endpointOrigin?: string,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function copyObject({
  accountId,
  bucketName,
  accessKeyId,
  secretAccessKey,
  sourceKey,
  destinationKey,
  endpointOrigin,
  fetchImpl = fetch,
}) {
  const { origin, host } = resolveEndpoint(accountId, endpointOrigin);
  const encodedBucket = encodeS3PathSegment(bucketName);
  const canonicalUri = `/${encodedBucket}/${encodeS3Key(destinationKey)}`;
  const copySource = `/${encodedBucket}/${encodeS3Key(sourceKey)}`;
  const url = `${origin}${canonicalUri}`;

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const signedHeaderMap = {
    host,
    'x-amz-content-sha256': EMPTY_PAYLOAD_SHA256,
    'x-amz-copy-source': copySource,
    'x-amz-date': amzDate,
    'x-amz-metadata-directive': 'COPY',
  };
  const authorization = signS3Request({
    method: 'PUT',
    canonicalUri,
    signedHeaderMap,
    payloadHash: EMPTY_PAYLOAD_SHA256,
    accessKeyId,
    secretAccessKey,
    amzDate,
  });

  const response = await fetchImpl(url, {
    method: 'PUT',
    headers: {
      'x-amz-content-sha256': EMPTY_PAYLOAD_SHA256,
      'x-amz-copy-source': copySource,
      'x-amz-date': amzDate,
      'x-amz-metadata-directive': 'COPY',
      Authorization: authorization,
    },
  });

  const responseText = await response.text();
  // S3 CopyObject can report server-side copy failures as HTTP 200 with an XML <Error> body.
  if (!response.ok || /<Error[\s>]/i.test(responseText)) {
    const detail = responseText.slice(0, 500);
    throw new Error(
      `CopyObject failed for ${publicUrlFor(destinationKey)} (from ${sourceKey}): HTTP ${response.status} ${detail}`,
    );
  }
}

/**
 * Two-phase publish: all versioned keys are uploaded first (with bounded concurrency),
 * then all `latest` aliases are promoted via server-side CopyObject (skipped for prereleases).
 * @param {{
 *   inputDir: string,
 *   version: string,
 *   accountId: string,
 *   accessKeyId: string,
 *   secretAccessKey: string,
 *   bucketName: string,
 *   uploadConcurrency?: number,
 *   copyConcurrency?: number,
 *   endpointOrigin?: string,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function publishSelfHosted({
  inputDir,
  version,
  accountId,
  accessKeyId,
  secretAccessKey,
  bucketName,
  uploadConcurrency = DEFAULT_UPLOAD_CONCURRENCY,
  copyConcurrency = DEFAULT_COPY_CONCURRENCY,
  endpointOrigin,
  fetchImpl = fetch,
}) {
  const parsed = parseReleaseVersion(version);
  const files = (await collectFiles(inputDir)).sort((left, right) => left.localeCompare(right));
  /** @type {{ filePath: string, mapped: NonNullable<ReturnType<typeof mapPrimaryAsset>> }[]} */
  const primaries = [];

  for (const filePath of files) {
    const relativePath = path.relative(inputDir, filePath).replaceAll(path.sep, '/');
    const mapped = mapPrimaryAsset(path.basename(relativePath));
    if (!mapped) {
      continue;
    }
    if (mapped.version !== version) {
      throw new Error(
        `Primary asset version mismatch for ${relativePath}: expected ${version}, got ${mapped.version}`,
      );
    }
    primaries.push({ filePath, mapped });
  }

  if (primaries.length !== EXPECTED_PRIMARY_ASSET_COUNT) {
    const foundNames = primaries.map((item) => `- ${path.basename(item.filePath)}`).join('\n');
    throw new Error(
      `Expected ${EXPECTED_PRIMARY_ASSET_COUNT} primary installers for self-hosted upload, found ${primaries.length}.${foundNames ? `\n${foundNames}` : ''}`,
    );
  }

  await runWithConcurrency(primaries, uploadConcurrency, async ({ filePath, mapped }) => {
    const size = (await stat(filePath)).size;
    const objectKey = objectKeyFor(mapped, version);
    console.log(`Uploading ${publicUrlFor(objectKey)} (${size} bytes)`);
    await uploadObject({
      accountId,
      bucketName,
      accessKeyId,
      secretAccessKey,
      objectKey,
      filePath,
      endpointOrigin,
      fetchImpl,
    });
  });

  if (parsed.prerelease) {
    console.log(
      `Self-hosted upload complete: ${primaries.length} primaries (version keys only; skipped latest because ${parsed.channel} prerelease)`,
    );
    return { uploaded: primaries.length, copied: 0, prerelease: true };
  }

  await runWithConcurrency(primaries, copyConcurrency, async ({ mapped }) => {
    const sourceKey = objectKeyFor(mapped, version);
    const destinationKey = objectKeyFor(mapped, 'latest');
    console.log(`Copying ${publicUrlFor(destinationKey)} <- ${sourceKey}`);
    await copyObject({
      accountId,
      bucketName,
      accessKeyId,
      secretAccessKey,
      sourceKey,
      destinationKey,
      endpointOrigin,
      fetchImpl,
    });
  });

  console.log(
    `Self-hosted upload complete: ${primaries.length} primaries uploaded + ${primaries.length} latest aliases copied`,
  );
  return { uploaded: primaries.length, copied: primaries.length, prerelease: false };
}

async function main() {
  const inputDir = path.resolve(readArg('--input') ?? path.join(repoRoot, 'dist', 'release'));
  const version = readArg('--version') ?? process.env.RELEASE_VERSION;
  const accountId = process.env.SPIRIT_CLOUDFLARE_ACCOUNT_ID?.trim() ?? '';
  const accessKeyId = process.env.SPIRIT_CLOUDFLARE_ACCESS_KEY_ID?.trim() ?? '';
  const secretAccessKey = process.env.SPIRIT_CLOUDFLARE_SECRET_ACCESS_KEY?.trim() ?? '';
  const bucketName = process.env.SPIRIT_CLOUDFLARE_BUCKET_NAME?.trim() ?? '';

  if (!version) {
    usage();
    console.error('Invalid or missing --version.');
    process.exit(1);
  }

  try {
    parseReleaseVersion(version);
  } catch (error) {
    usage();
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    usage();
    console.error(
      'Missing SPIRIT_CLOUDFLARE_ACCOUNT_ID, SPIRIT_CLOUDFLARE_ACCESS_KEY_ID, SPIRIT_CLOUDFLARE_SECRET_ACCESS_KEY, or SPIRIT_CLOUDFLARE_BUCKET_NAME.',
    );
    process.exit(1);
  }

  try {
    await publishSelfHosted({
      inputDir,
      version,
      accountId,
      accessKeyId,
      secretAccessKey,
      bucketName,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
