import fs from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";

import type { AppLocale } from "@/i18n/config";

const MONOREPO_ROOT = path.resolve(process.cwd(), "../..");

const PACKAGE_CSS_PATHS: Record<string, string> = {
  "@fontsource/inter": path.join(MONOREPO_ROOT, "node_modules/@fontsource/inter/400.css"),
  "@fontsource/noto-sans-arabic": path.join(
    MONOREPO_ROOT,
    "node_modules/@fontsource/noto-sans-arabic/400.css",
  ),
  "@fontsource/noto-sans-sc": path.join(
    MONOREPO_ROOT,
    "node_modules/@fontsource/noto-sans-sc/400.css",
  ),
  "@fontsource/noto-sans-tc": path.join(
    MONOREPO_ROOT,
    "node_modules/@fontsource/noto-sans-tc/400.css",
  ),
  "@fontsource/noto-sans-jp": path.join(
    MONOREPO_ROOT,
    "node_modules/@fontsource/noto-sans-jp/400.css",
  ),
  "@fontsource/noto-sans-kr": path.join(
    MONOREPO_ROOT,
    "node_modules/@fontsource/noto-sans-kr/400.css",
  ),
};

type UnicodeRange = [start: number, end: number];

export type FontRecord = {
  family: string;
  filePath: string;
  ranges: UnicodeRange[];
};

export type OgFont = {
  name: string;
  data: Buffer;
  weight: 400;
  style: "normal";
};

export type OgFontSet = {
  fonts: OgFont[];
  fontFamily: string;
  text: string;
};

const manifestCache = new Map<string, Promise<FontRecord[]>>();
const bufferCache = new Map<string, Promise<Buffer>>();

const LOCALE_FONT_PACKAGES: Partial<Record<AppLocale, string>> = {
  "zh-Hans-CN": "@fontsource/noto-sans-sc",
  "zh-Hant-TW": "@fontsource/noto-sans-tc",
  ja: "@fontsource/noto-sans-jp",
  ko: "@fontsource/noto-sans-kr",
  ar: "@fontsource/noto-sans-arabic",
};

function parseUnicodeRanges(value: string): UnicodeRange[] {
  return value.split(",").map((part) => {
    const normalized = part.trim().replace(/^U\+/i, "");
    const [start, end] = normalized.split("-").map((hex) => Number.parseInt(hex, 16));
    return [start, end ?? start];
  });
}

export function parseFontCss(css: string, cssPath: string): FontRecord[] {
  const records: FontRecord[] = [];
  for (const match of css.matchAll(/@font-face\s*{([^}]+)}/g)) {
    const block = match[1];
    const family = block.match(/font-family:\s*['"]([^'"]+)['"]/)?.[1];
    const source = block.match(/url\(['"]?([^)'"]+\.woff)['"]?\)/)?.[1];
    const unicodeRange = block.match(/unicode-range:\s*([^;]+);/)?.[1];
    if (!family || !source || !unicodeRange) continue;
    records.push({
      family,
      filePath: path.resolve(path.dirname(cssPath), source),
      ranges: parseUnicodeRanges(unicodeRange),
    });
  }
  return records;
}

function covers(record: FontRecord, codePoint: number): boolean {
  return record.ranges.some(([start, end]) => start <= codePoint && codePoint <= end);
}

function isCovered(records: FontRecord[], character: string): boolean {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) return false;
  return records.some((record) => covers(record, codePoint));
}

export function sanitizeOgText(text: string, records: FontRecord[]): string {
  return Array.from(text, (character) => {
    if (/\p{Extended_Pictographic}/u.test(character)) return "�";
    if (/\s/.test(character)) return character;
    return isCovered(records, character) ? character : "�";
  }).join("");
}

function selectRecords(records: FontRecord[], text: string): FontRecord[] {
  const uniqueCodePoints: number[] = [];
  const seen = new Set<number>();
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && !seen.has(codePoint)) {
      seen.add(codePoint);
      uniqueCodePoints.push(codePoint);
    }
  }
  return records.filter((record) =>
    uniqueCodePoints.some((codePoint) => covers(record, codePoint)),
  );
}

async function loadManifest(packageName: string): Promise<FontRecord[]> {
  let pending = manifestCache.get(packageName);
  if (!pending) {
    const cssPath = PACKAGE_CSS_PATHS[packageName];
    if (!cssPath) throw new Error(`Unknown OG font package: ${packageName}`);
    pending = fs
      .readFile(/*turbopackIgnore: true*/ cssPath, "utf8")
      .then((css) => parseFontCss(css, cssPath));
    manifestCache.set(packageName, pending);
  }
  return pending;
}

const NOTO_SANS_ARABIC_DIR = path.dirname(PACKAGE_CSS_PATHS["@fontsource/noto-sans-arabic"]);
const WOFF_SIGNATURE = 0x774f4646; // "wOFF"
const WOFF_HEADER_SIZE = 44;
const WOFF_TABLE_ENTRY_SIZE = 20;
const SFNT_HEADER_SIZE = 12;
const SFNT_TABLE_RECORD_SIZE = 16;
const SFNT_CHECKSUM_MAGIC = 0xb1b0afba;

type SfntTable = {
  tag: string;
  data: Buffer;
};

function calculateSfntChecksum(buffer: Buffer, start: number, length: number): number {
  let sum = 0;
  const end = start + length;
  for (let offset = start; offset < end; offset += 4) {
    sum = (sum + buffer.readUInt32BE(offset)) >>> 0;
  }
  return sum;
}

/**
 * Unpacks a WOFF font buffer to an SFNT buffer with the `GSUB` table omitted.
 *
 * `next/og`'s bundled `opentype.js` throws `lookupType: 5 - substFormat: 3 is not yet supported`
 * when shaping Arabic text with `@fontsource/noto-sans-arabic` v2+ (`rlig` lookups #31/#32),
 * including on combining diacritics such as `U+064F` and `U+0651`. Because Arabic OG leaves are
 * pre-shaped to Presentation Forms-B (`U+FE80..U+FEFC`) in `arabic.ts` before reaching Satori,
 * omitting `GSUB` avoids the unsupported lookup crash without changing font metrics or `cmap`.
 */
export function stripGsubToSfnt(woff: Buffer): Buffer {
  if (woff.byteLength < WOFF_HEADER_SIZE || woff.readUInt32BE(0) !== WOFF_SIGNATURE) {
    throw new Error("Expected a valid WOFF font buffer");
  }

  const flavor = woff.readUInt32BE(4);
  const numTables = woff.readUInt16BE(12);
  const directoryEnd = WOFF_HEADER_SIZE + numTables * WOFF_TABLE_ENTRY_SIZE;
  if (directoryEnd > woff.byteLength) {
    throw new Error("Truncated WOFF table directory");
  }

  const tables: SfntTable[] = [];
  for (let i = 0; i < numTables; i += 1) {
    const entryOffset = WOFF_HEADER_SIZE + i * WOFF_TABLE_ENTRY_SIZE;
    const tag = woff.toString("ascii", entryOffset, entryOffset + 4);
    if (tag === "GSUB") continue;

    const dataOffset = woff.readUInt32BE(entryOffset + 4);
    const compLength = woff.readUInt32BE(entryOffset + 8);
    const origLength = woff.readUInt32BE(entryOffset + 12);
    if (compLength > origLength || dataOffset + compLength > woff.byteLength) {
      throw new Error(`Invalid WOFF table bounds for ${tag}`);
    }

    const raw = woff.subarray(dataOffset, dataOffset + compLength);
    const data = compLength < origLength ? inflateSync(raw) : Buffer.from(raw);
    if (data.byteLength !== origLength) {
      throw new Error(`Unexpected inflated size for WOFF table ${tag}`);
    }
    tables.push({ tag, data });
  }

  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const outNumTables = tables.length;
  const entrySelector = outNumTables > 0 ? Math.floor(Math.log2(outNumTables)) : 0;
  const searchRange = outNumTables > 0 ? (1 << entrySelector) * SFNT_TABLE_RECORD_SIZE : 0;
  const rangeShift = outNumTables * SFNT_TABLE_RECORD_SIZE - searchRange;

  let totalSize = SFNT_HEADER_SIZE + outNumTables * SFNT_TABLE_RECORD_SIZE;
  const offsets: number[] = [];
  for (const table of tables) {
    offsets.push(totalSize);
    totalSize += (table.data.byteLength + 3) & ~3;
  }

  const sfnt = Buffer.alloc(totalSize);
  sfnt.writeUInt32BE(flavor, 0);
  sfnt.writeUInt16BE(outNumTables, 4);
  sfnt.writeUInt16BE(searchRange, 6);
  sfnt.writeUInt16BE(entrySelector, 8);
  sfnt.writeUInt16BE(rangeShift, 10);

  let headOffset = -1;
  for (let i = 0; i < outNumTables; i += 1) {
    const table = tables[i];
    const tableOffset = offsets[i];
    const paddedLength = (table.data.byteLength + 3) & ~3;
    table.data.copy(sfnt, tableOffset);
    if (table.tag === "head" && table.data.byteLength >= 12) {
      headOffset = tableOffset;
      sfnt.writeUInt32BE(0, headOffset + 8);
    }

    const checksum = calculateSfntChecksum(sfnt, tableOffset, paddedLength);
    const recordOffset = SFNT_HEADER_SIZE + i * SFNT_TABLE_RECORD_SIZE;
    sfnt.write(table.tag, recordOffset, 4, "ascii");
    sfnt.writeUInt32BE(checksum, recordOffset + 4);
    sfnt.writeUInt32BE(tableOffset, recordOffset + 8);
    sfnt.writeUInt32BE(table.data.byteLength, recordOffset + 12);
  }

  if (headOffset !== -1) {
    const fontChecksum = calculateSfntChecksum(sfnt, 0, totalSize);
    sfnt.writeUInt32BE((SFNT_CHECKSUM_MAGIC - fontChecksum) >>> 0, headOffset + 8);
  }

  return sfnt;
}

function isNotoSansArabicFont(filePath: string): boolean {
  const relative = path.relative(NOTO_SANS_ARABIC_DIR, filePath);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function readFontBuffer(filePath: string): Promise<Buffer> {
  let pending = bufferCache.get(filePath);
  if (!pending) {
    pending = fs
      .readFile(/*turbopackIgnore: true*/ filePath)
      .then((buffer) => (isNotoSansArabicFont(filePath) ? stripGsubToSfnt(buffer) : buffer));
    bufferCache.set(filePath, pending);
  }
  return pending;
}

export async function loadOgFonts(text: string, locale: AppLocale): Promise<OgFontSet> {
  const packages = ["@fontsource/inter", LOCALE_FONT_PACKAGES[locale]].filter(
    (packageName): packageName is string => Boolean(packageName),
  );
  const manifests = await Promise.all(packages.map(loadManifest));
  const records = manifests.flat();
  const sanitizedText = sanitizeOgText(text, records);
  const selected = selectRecords(records, sanitizedText);
  const fonts = await Promise.all(
    selected.map(async (record) => ({
      name: record.family,
      data: await readFontBuffer(record.filePath),
      weight: 400 as const,
      style: "normal" as const,
    })),
  );
  const fontFamily = [...new Set(selected.map((record) => record.family))].join(", ");
  return { fonts, fontFamily, text: sanitizedText };
}
