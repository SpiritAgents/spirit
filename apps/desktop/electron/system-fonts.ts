import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { listAvailableFontFamilies } from "./macos-appkit.js";

const execFileAsync = promisify(execFile);

export const WINDOWS_FONTS_MAX_BUFFER = 8 * 1024 * 1024;
export const MACOS_FONTS_MAX_BUFFER = 64 * 1024 * 1024;
export const LINUX_FONTS_MAX_BUFFER = 16 * 1024 * 1024;

export interface SystemFontsCommandOptions {
  maxBuffer: number;
  windowsHide?: boolean;
}

export type SystemFontsCommandRunner = (
  file: string,
  args: readonly string[],
  options: SystemFontsCommandOptions,
) => Promise<{ stdout: string }>;

export type MacNativeFontsLister = () => string[] | null | Promise<string[] | null>;

export interface SystemFontsLoaderOptions {
  platform?: NodeJS.Platform;
  runCommand?: SystemFontsCommandRunner;
  listMacNativeFonts?: MacNativeFontsLister;
}

export interface SystemFontsLoader {
  listSystemFonts(): Promise<string[]>;
  clearCache(): void;
}

const defaultRunCommand: SystemFontsCommandRunner = (file, args, options) =>
  execFileAsync(file, [...args], options);

export function createSystemFontsLoader(options: SystemFontsLoaderOptions = {}): SystemFontsLoader {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const listMacNativeFonts = options.listMacNativeFonts ?? listAvailableFontFamilies;

  let cachedSystemFonts: string[] | undefined;
  let inFlightSystemFonts: Promise<string[]> | undefined;

  return {
    listSystemFonts(): Promise<string[]> {
      if (cachedSystemFonts) {
        return Promise.resolve(cachedSystemFonts);
      }
      if (inFlightSystemFonts) {
        return inFlightSystemFonts;
      }

      const pending = (async () => {
        const rawFonts =
          platform === "win32"
            ? await listWindowsFonts(runCommand)
            : platform === "darwin"
              ? await listMacFonts(runCommand, listMacNativeFonts)
              : platform === "linux"
                ? await listLinuxFonts(runCommand)
                : [];
        const normalized = normalizeFontFamilies(rawFonts);
        cachedSystemFonts = normalized;
        return normalized;
      })()
        .catch((error: unknown) => {
          console.warn(`[spirit-desktop] list ${platform} fonts failed:`, error);
          throw error;
        })
        .finally(() => {
          if (inFlightSystemFonts === pending) {
            inFlightSystemFonts = undefined;
          }
        });

      inFlightSystemFonts = pending;
      return pending;
    },
    clearCache(): void {
      cachedSystemFonts = undefined;
    },
  };
}

const defaultSystemFontsLoader = createSystemFontsLoader();

export function listSystemFonts(): Promise<string[]> {
  return defaultSystemFontsLoader.listSystemFonts();
}

async function listWindowsFonts(runCommand: SystemFontsCommandRunner): Promise<string[]> {
  const script = [
    "Add-Type -AssemblyName System.Drawing",
    "$fonts = New-Object System.Drawing.Text.InstalledFontCollection",
    "$fonts.Families | ForEach-Object { $_.Name } | ConvertTo-Json -Compress",
  ].join("; ");

  const { stdout } = await runCommand("powershell.exe", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    maxBuffer: WINDOWS_FONTS_MAX_BUFFER,
  });
  return parseJsonStringList(stdout);
}

async function listMacFonts(
  runCommand: SystemFontsCommandRunner,
  listMacNativeFonts: MacNativeFontsLister,
): Promise<string[]> {
  try {
    const nativeFonts = await listMacNativeFonts();
    if (Array.isArray(nativeFonts)) {
      const nonEmpty = nativeFonts.filter(
        (font): font is string => typeof font === "string" && font.trim().length > 0,
      );
      if (nonEmpty.length > 0) {
        return nonEmpty;
      }
    }
  } catch (error: unknown) {
    console.warn(
      "[spirit-desktop] native macOS font enumeration failed, falling back to system_profiler:",
      error,
    );
  }

  const { stdout } = await runCommand("system_profiler", ["SPFontsDataType", "-json"], {
    maxBuffer: MACOS_FONTS_MAX_BUFFER,
  });
  const parsed = JSON.parse(stdout) as unknown;
  return collectFontFamiliesFromSystemProfiler(parsed);
}

async function listLinuxFonts(runCommand: SystemFontsCommandRunner): Promise<string[]> {
  const { stdout } = await runCommand("fc-list", [":", "family"], {
    maxBuffer: LINUX_FONTS_MAX_BUFFER,
  });
  return parseFontconfigFamilyOutput(stdout);
}

/**
 * Parses `fc-list : family` output where each line may contain comma-separated family aliases
 * and escaped commas (`\,`).
 */
export function parseFontconfigFamilyOutput(raw: string): string[] {
  const families: string[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (!line.trim()) {
      continue;
    }
    let current = "";
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (ch === "\\" && i + 1 < line.length) {
        const next = line[i + 1]!;
        if (next === "," || next === "\\") {
          current += next;
          i += 1;
          continue;
        }
      }
      if (ch === ",") {
        const trimmed = current.trim();
        if (trimmed) {
          families.push(trimmed);
        }
        current = "";
        continue;
      }
      current += ch;
    }
    const trailing = current.trim();
    if (trailing) {
      families.push(trailing);
    }
  }
  return families;
}

function parseJsonStringList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  const parsed = JSON.parse(trimmed) as unknown;
  if (typeof parsed === "string") {
    return [parsed];
  }
  if (Array.isArray(parsed)) {
    return parsed.filter((item): item is string => typeof item === "string");
  }
  return [];
}

function collectFontFamiliesFromSystemProfiler(value: unknown): string[] {
  const result: string[] = [];

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    const family = record.family;
    if (typeof family === "string") {
      result.push(family);
    }
    for (const child of Object.values(record)) {
      visit(child);
    }
  };

  visit(value);
  return result;
}

function normalizeFontFamilies(fonts: string[]): string[] {
  const collator = new Intl.Collator(undefined, { sensitivity: "base" });
  return Array.from(new Set(fonts.map((font) => font.trim()).filter(Boolean))).sort(
    collator.compare,
  );
}
