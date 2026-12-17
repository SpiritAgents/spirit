import assert from "node:assert/strict";
import { readdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, test } from "vitest";
import { createTempDir } from "./fixtures/temp-dir.mjs";

import i18nHost from "@spiritagent/i18n/host";

import {
  CLIPBOARD_PASTE_DIR_NAME,
  assertReadableImageFileForSave,
  buildClipboardPasteFileName,
  buildSaveImageDialogOptions,
  pruneClipboardPasteDir,
  writeClipboardPastePng,
} from "../../electron/media-preview-assets.ts";

describe("media-preview-assets clipboard-paste and save-image-as", () => {
  test("buildClipboardPasteFileName generates unique UUID-suffixed names even at identical timestamps", () => {
    const first = buildClipboardPasteFileName("paste", 1_700_000_000_000);
    const second = buildClipboardPasteFileName("paste", 1_700_000_000_000);
    const element = buildClipboardPasteFileName("element", 1_700_000_000_000);

    assert.notEqual(first, second);
    assert.match(first, /^paste-1700000000000-[0-9a-f-]{36}\.png$/);
    assert.match(element, /^element-1700000000000-[0-9a-f-]{36}\.png$/);
  });

  test("writeClipboardPastePng writes unique files and pruneClipboardPasteDir enforces age and count retention", async () => {
    const dataDir = createTempDir();
    assert.equal(await pruneClipboardPasteDir({ dataDir }), 0);

    const fileA = await writeClipboardPastePng("paste", Buffer.from("png-a"), dataDir);
    const fileB = await writeClipboardPastePng("element", Buffer.from("png-b"), dataDir);
    assert.notEqual(fileA, fileB);

    const pasteDir = path.join(dataDir, CLIPBOARD_PASTE_DIR_NAME);
    const oldFile = path.join(pasteDir, "paste-1000.png");
    const keepNew1 = path.join(pasteDir, "paste-2000-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png");
    const keepNew2 = path.join(pasteDir, "element-3000-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.png");
    const unrelatedFile = path.join(pasteDir, "notes.txt");
    await writeFile(oldFile, "old");
    await writeFile(keepNew1, "new1");
    await writeFile(keepNew2, "new2");
    await writeFile(unrelatedFile, "unrelated");

    const nowMs = 10_000_000;
    const setAge = async (filePath, ageMs) => {
      const timeSec = (nowMs - ageMs) / 1000;
      await utimes(filePath, timeSec, timeSec);
    };

    await setAge(oldFile, 10_000); // expired (> maxAgeMs 5_000)
    await setAge(fileA, 4_000);
    await setAge(fileB, 3_000);
    await setAge(keepNew1, 2_000);
    await setAge(keepNew2, 1_000);

    const removed = await pruneClipboardPasteDir({
      dataDir,
      maxAgeMs: 5_000,
      maxFiles: 2,
      nowMs,
    });
    assert.equal(removed, 3);

    const remaining = (await readdir(pasteDir)).sort();
    assert.deepEqual(
      remaining,
      [path.basename(keepNew2), path.basename(unrelatedFile), path.basename(keepNew1)].sort(),
    );
  });

  test("assertReadableImageFileForSave throws localized missing-file error on ENOENT, ENOTDIR, and directories", async () => {
    const dir = createTempDir();
    const realFile = path.join(dir, "photo.png");
    await writeFile(realFile, "png-bytes");

    await assertReadableImageFileForSave(realFile);

    const prevLang = i18nHost.language;
    try {
      await i18nHost.changeLanguage("en-US");
      const expectedMissing = i18nHost.t("app.saveImageAsFileMissing");

      for (const unavailable of [
        path.join(dir, "missing.png"),
        path.join(realFile, "child.png"),
        dir,
      ]) {
        await assert.rejects(() => assertReadableImageFileForSave(unavailable), {
          message: expectedMissing,
        });
      }
    } finally {
      await i18nHost.changeLanguage(prevLang);
    }
  });

  test("buildSaveImageDialogOptions localizes filter names via i18nHost", async () => {
    const prevLang = i18nHost.language;
    try {
      for (const locale of ["en-US", "zh-Hans-CN"]) {
        await i18nHost.changeLanguage(locale);
        const options = buildSaveImageDialogOptions("images/demo.webp", ".webp");
        assert.equal(options.defaultPath, "demo.webp");
        assert.deepEqual(options.filters, [
          { name: i18nHost.t("app.saveImageAsFilterImage"), extensions: ["webp"] },
          { name: i18nHost.t("app.saveImageAsFilterAllFiles"), extensions: ["*"] },
        ]);
      }
    } finally {
      await i18nHost.changeLanguage(prevLang);
    }
  });
});
