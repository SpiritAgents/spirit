import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import type * as SpiritCliShellModule from "../src/lib/spirit-cli-shell";
import type * as SpiritDownloadUrlsModule from "../src/lib/spirit-download-urls";

const {
  SPIRIT_CLI_INSTALL_CURL,
  SPIRIT_CLI_INSTALL_POWERSHELL,
  defaultSpiritCliShellForPlatform,
  resolveSpiritCliInstallCommandForShell,
} = (await import(
  new URL("../src/lib/spirit-cli-shell.ts", import.meta.url).href
)) as typeof SpiritCliShellModule;

const { SPIRIT_DESKTOP_DOWNLOAD_OPTIONS, spiritDesktopDownloadUrl } = (await import(
  new URL("../src/lib/spirit-download-urls.ts", import.meta.url).href
)) as typeof SpiritDownloadUrlsModule;

test("SPIRIT_DESKTOP_DOWNLOAD_OPTIONS covers macOS, Windows, and Linux architectures", () => {
  const ids = SPIRIT_DESKTOP_DOWNLOAD_OPTIONS.map((option) => option.id);
  assert.deepEqual(ids, [
    "darwin-arm64",
    "darwin-x64",
    "windows-x64",
    "windows-arm64",
    "linux-x64",
    "linux-arm64",
  ]);

  for (const option of SPIRIT_DESKTOP_DOWNLOAD_OPTIONS) {
    assert.equal(option.url, spiritDesktopDownloadUrl(option.os, option.arch));
    assert.ok(option.url.startsWith("https://"));
  }
});

test("CLI shell helpers map platforms and shells to curl or PowerShell commands", () => {
  assert.equal(defaultSpiritCliShellForPlatform("Windows"), "powershell");
  assert.equal(defaultSpiritCliShellForPlatform("macOS"), "unix");
  assert.equal(defaultSpiritCliShellForPlatform("Linux"), "unix");
  assert.equal(defaultSpiritCliShellForPlatform(null), "unix");

  assert.equal(resolveSpiritCliInstallCommandForShell("unix"), SPIRIT_CLI_INSTALL_CURL);
  assert.equal(resolveSpiritCliInstallCommandForShell("powershell"), SPIRIT_CLI_INSTALL_POWERSHELL);
  assert.ok(SPIRIT_CLI_INSTALL_CURL.includes("/install | bash"));
  assert.ok(SPIRIT_CLI_INSTALL_POWERSHELL.includes("/install.ps1 | iex"));
});

test("all 10 site locales define download platform switcher and release labels", () => {
  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const files = readdirSync(localesDir).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 10);

  for (const file of files) {
    const parsed = JSON.parse(readFileSync(new URL(file, localesDir), "utf8")) as {
      download?: Record<string, unknown>;
    };
    const download = parsed.download ?? {};
    for (const key of [
      "copyInstall",
      "copied",
      "allReleases",
      "otherDownloadsAria",
      "cliPlatformAria",
    ]) {
      assert.equal(typeof download[key], "string", `${file} missing download.${key}`);
      assert.ok((download[key] as string).trim().length > 0, `${file} empty download.${key}`);
    }
  }
});
