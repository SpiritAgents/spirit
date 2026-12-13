import assert from "node:assert/strict";
import { test } from "vitest";

import {
  parseFileUriList,
  parseGnomeCopiedFiles,
  parseMacOsFilenamesPlist,
  parseWindowsDropFilesBuffer,
  parseWindowsFileNameWBuffer,
  readClipboardFilePathsFromReader,
} from "../../electron/clipboard-file-paths.ts";

function createFakeClipboardReader(buffers = {}, texts = {}) {
  return {
    readBuffer(format) {
      return buffers[format] ?? Buffer.alloc(0);
    },
    read(format) {
      return texts[format] ?? "";
    },
  };
}

function buildWindowsDropFiles(paths, { wide = true } = {}) {
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0); // pFiles offset
  header.writeUInt32LE(wide ? 1 : 0, 16); // fWide
  const body = Buffer.from(`${paths.join("\0")}\0\0`, wide ? "utf16le" : "utf8");
  return Buffer.concat([header, body]);
}

test("parseMacOsFilenamesPlist decodes multiple Finder paths and XML entities", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
  <string>/Users/alice/Docs/a &amp; b &lt;draft&gt;.pdf</string>
  <string>/Users/alice/Photos/it&apos;s &quot;final&quot; &#x2605;.png</string>
  <string>/Users/alice/Docs/a &amp; b &lt;draft&gt;.pdf</string>
</array>
</plist>`;

  assert.deepEqual(parseMacOsFilenamesPlist(Buffer.from(xml, "utf8")), [
    "/Users/alice/Docs/a & b <draft>.pdf",
    '/Users/alice/Photos/it\'s "final" ★.png',
  ]);
});

test("readClipboardFilePathsFromReader on macOS prefers NSFilenamesPboardType and falls back to public.file-url", () => {
  const plistReader = createFakeClipboardReader({
    NSFilenamesPboardType: Buffer.from(
      "<plist><array><string>/Users/alice/notes.md</string><string>/Users/alice/photo.png</string></array></plist>",
      "utf8",
    ),
    "public.file-url": Buffer.from("file:///Users/alice/notes.md", "utf8"),
  });
  assert.deepEqual(readClipboardFilePathsFromReader(plistReader, "darwin"), [
    "/Users/alice/notes.md",
    "/Users/alice/photo.png",
  ]);

  const fileUrlReader = createFakeClipboardReader({
    "public.file-url": Buffer.from("file:///Users/alice/my%20file.txt\0", "utf8"),
  });
  assert.deepEqual(readClipboardFilePathsFromReader(fileUrlReader, "darwin"), [
    "/Users/alice/my file.txt",
  ]);
});

test("parseWindowsDropFilesBuffer and FileNameW decode multi-file and single-file Explorer clipboards", () => {
  const wideDrop = buildWindowsDropFiles(
    ["C:\\Users\\alice\\report.pdf", "C:\\Users\\alice\\notes.md"],
    { wide: true },
  );
  assert.deepEqual(parseWindowsDropFilesBuffer(wideDrop), [
    "C:\\Users\\alice\\report.pdf",
    "C:\\Users\\alice\\notes.md",
  ]);

  const ansiDrop = buildWindowsDropFiles(["C:\\temp\\a.txt", "C:\\temp\\b.txt"], { wide: false });
  assert.deepEqual(parseWindowsDropFilesBuffer(ansiDrop), ["C:\\temp\\a.txt", "C:\\temp\\b.txt"]);

  const fileNameW = Buffer.from("C:\\Users\\alice\\photo.png\0extra", "utf16le");
  assert.deepEqual(parseWindowsFileNameWBuffer(fileNameW), ["C:\\Users\\alice\\photo.png"]);

  const winReader = createFakeClipboardReader({
    CF_HDROP: wideDrop,
  });
  assert.deepEqual(readClipboardFilePathsFromReader(winReader, "win32"), [
    "C:\\Users\\alice\\report.pdf",
    "C:\\Users\\alice\\notes.md",
  ]);

  const fallbackWinReader = createFakeClipboardReader({
    FileNameW: fileNameW,
  });
  assert.deepEqual(readClipboardFilePathsFromReader(fallbackWinReader, "win32"), [
    "C:\\Users\\alice\\photo.png",
  ]);
});

test("parseGnomeCopiedFiles and parseFileUriList handle Linux file copies and ignore web URLs", () => {
  const gnomeRaw = "copy\nfile:///home/alice/spec.md\nfile:///home/alice/my%20diagram.png\n";
  assert.deepEqual(parseGnomeCopiedFiles(gnomeRaw, "linux"), [
    "/home/alice/spec.md",
    "/home/alice/my diagram.png",
  ]);

  const uriList = [
    "# copied links and files",
    "https://example.test/page",
    "file:///home/alice/report.pdf",
    "file:///home/alice/my%20notes.txt",
  ].join("\r\n");
  assert.deepEqual(parseFileUriList(uriList, "linux"), [
    "/home/alice/report.pdf",
    "/home/alice/my notes.txt",
  ]);

  const linuxReader = createFakeClipboardReader({
    "text/uri-list": Buffer.from(uriList, "utf8"),
  });
  assert.deepEqual(readClipboardFilePathsFromReader(linuxReader, "linux"), [
    "/home/alice/report.pdf",
    "/home/alice/my notes.txt",
  ]);
});

test("malformed or empty clipboard buffers return an empty list without throwing", () => {
  assert.deepEqual(parseMacOsFilenamesPlist(Buffer.from("bplist00binary", "utf8")), []);
  assert.deepEqual(parseWindowsDropFilesBuffer(Buffer.alloc(10)), []);
  assert.deepEqual(parseFileUriList("https://example.test\nnot-a-uri", "darwin"), []);
  assert.deepEqual(
    readClipboardFilePathsFromReader(
      {
        readBuffer() {
          throw new Error("unavailable");
        },
      },
      "darwin",
    ),
    [],
  );
});
