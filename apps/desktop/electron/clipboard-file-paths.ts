import { fileURLToPath } from "node:url";

export type ClipboardBufferReader = {
  readBuffer(format: string): Buffer;
  read?(format: string): string;
};

const WINDOWS_DROPFILES_HEADER_BYTES = 20;

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g,
    (_match, hex?: string, dec?: string, named?: string) => {
      if (hex) {
        const codePoint = Number.parseInt(hex, 16);
        return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : "";
      }
      if (dec) {
        const codePoint = Number.parseInt(dec, 10);
        return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : "";
      }
      switch (named) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return "";
      }
    },
  );
}

function fileUriToLocalPath(rawUri: string, platform: NodeJS.Platform): string | null {
  const cleaned = rawUri.replace(/\0+$/g, "").trim();
  if (!cleaned || !/^file:/i.test(cleaned)) {
    return null;
  }
  try {
    return fileURLToPath(cleaned, { windows: platform === "win32" });
  } catch {
    return null;
  }
}

function dedupePaths(paths: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const trimmed = raw.replace(/\0+$/g, "").trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Parses macOS `NSFilenamesPboardType` XML property list payloads (`<plist><array><string>…</string></array></plist>`).
 */
export function parseMacOsFilenamesPlist(buffer: Buffer): string[] {
  if (buffer.length === 0) {
    return [];
  }
  const xml = buffer.toString("utf8");
  const arrayMatch = /<array\b[^>]*>([\s\S]*?)<\/array>/i.exec(xml);
  if (!arrayMatch) {
    return [];
  }
  const body = arrayMatch[1] ?? "";
  const paths: string[] = [];
  for (const match of body.matchAll(/<string>([\s\S]*?)<\/string>/gi)) {
    const decoded = decodeXmlEntities(match[1] ?? "").trim();
    if (decoded) {
      paths.push(decoded);
    }
  }
  return dedupePaths(paths);
}

/**
 * Parses a Win32 `CF_HDROP` `DROPFILES` struct (20-byte header followed by a double-null-terminated
 * list of UTF-16LE or ANSI/UTF-8 paths).
 */
export function parseWindowsDropFilesBuffer(buffer: Buffer): string[] {
  if (buffer.length < WINDOWS_DROPFILES_HEADER_BYTES) {
    return [];
  }
  const offset = buffer.readUInt32LE(0);
  if (offset < WINDOWS_DROPFILES_HEADER_BYTES || offset >= buffer.length) {
    return [];
  }
  const isWide = buffer.readUInt32LE(16) !== 0;
  const payload = buffer.subarray(offset);
  const decoded = isWide ? payload.toString("utf16le") : payload.toString("utf8");
  const paths: string[] = [];
  for (const entry of decoded.split("\0")) {
    if (!entry) {
      break;
    }
    paths.push(entry);
  }
  return dedupePaths(paths);
}

/**
 * Parses a Win32 `FileNameW` UTF-16LE null-terminated single file path buffer.
 */
export function parseWindowsFileNameWBuffer(buffer: Buffer): string[] {
  if (buffer.length < 2) {
    return [];
  }
  const decoded = buffer.toString("utf16le");
  const firstNull = decoded.indexOf("\0");
  const candidate = (firstNull === -1 ? decoded : decoded.slice(0, firstNull)).trim();
  return candidate ? [candidate] : [];
}

/**
 * Parses RFC 2483 `text/uri-list` (or single `public.file-url`) payloads into local filesystem paths.
 * Ignores `#` comment lines and non-`file:` URIs (such as `http:` / `https:`).
 */
export function parseFileUriList(raw: string, platform: NodeJS.Platform): string[] {
  const paths: string[] = [];
  for (const line of raw.replace(/\0+$/g, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const localPath = fileUriToLocalPath(trimmed, platform);
    if (localPath) {
      paths.push(localPath);
    }
  }
  return dedupePaths(paths);
}

/**
 * Parses freedesktop `x-special/gnome-copied-files` (`copy\nfile:///...` or `cut\nfile:///...`).
 */
export function parseGnomeCopiedFiles(raw: string, platform: NodeJS.Platform): string[] {
  const lines = raw
    .replace(/\0+$/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return [];
  }
  const action = lines[0]?.toLowerCase();
  if (action !== "copy" && action !== "cut") {
    return [];
  }
  const paths: string[] = [];
  for (const line of lines.slice(1)) {
    const localPath = fileUriToLocalPath(line, platform);
    if (localPath) {
      paths.push(localPath);
    }
  }
  return dedupePaths(paths);
}

function safeReadBuffer(reader: ClipboardBufferReader, format: string): Buffer {
  try {
    const buf = reader.readBuffer(format);
    return Buffer.isBuffer(buf) ? buf : Buffer.alloc(0);
  } catch {
    return Buffer.alloc(0);
  }
}

function safeReadTextFormat(reader: ClipboardBufferReader, format: string): string {
  const buf = safeReadBuffer(reader, format);
  if (buf.length > 0) {
    return buf.toString("utf8");
  }
  if (typeof reader.read === "function") {
    try {
      const value = reader.read(format);
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Reads local filesystem paths copied to the OS clipboard across macOS, Windows, and Linux.
 */
export function readClipboardFilePathsFromReader(
  reader: ClipboardBufferReader,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === "darwin") {
    const fromPlist = parseMacOsFilenamesPlist(safeReadBuffer(reader, "NSFilenamesPboardType"));
    if (fromPlist.length > 0) {
      return fromPlist;
    }
    const fromFileUrl = parseFileUriList(safeReadTextFormat(reader, "public.file-url"), platform);
    if (fromFileUrl.length > 0) {
      return fromFileUrl;
    }
    return parseFileUriList(safeReadTextFormat(reader, "text/uri-list"), platform);
  }

  if (platform === "win32") {
    const fromDropFiles = parseWindowsDropFilesBuffer(safeReadBuffer(reader, "CF_HDROP"));
    if (fromDropFiles.length > 0) {
      return fromDropFiles;
    }
    const fromFileNameW = parseWindowsFileNameWBuffer(safeReadBuffer(reader, "FileNameW"));
    if (fromFileNameW.length > 0) {
      return fromFileNameW;
    }
    return parseFileUriList(safeReadTextFormat(reader, "text/uri-list"), platform);
  }

  const fromGnome = parseGnomeCopiedFiles(
    safeReadTextFormat(reader, "x-special/gnome-copied-files"),
    platform,
  );
  if (fromGnome.length > 0) {
    return fromGnome;
  }
  return parseFileUriList(safeReadTextFormat(reader, "text/uri-list"), platform);
}
