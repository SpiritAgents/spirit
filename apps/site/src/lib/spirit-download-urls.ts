import { product } from "@spiritagent/product";

export type SpiritDownloadOs = "darwin" | "windows" | "linux";
export type SpiritDownloadArch = "x64" | "arm64" | "ia32";

const DESKTOP_FILENAMES: Record<SpiritDownloadOs, Partial<Record<SpiritDownloadArch, string>>> = {
  darwin: {
    x64: `${product.name}-darwin-x64.dmg`,
    arm64: `${product.name}-darwin-arm64.dmg`,
  },
  windows: {
    x64: `${product.name}-windows-x64.exe`,
    ia32: `${product.name}-windows-ia32.exe`,
    arm64: `${product.name}-windows-arm64.exe`,
  },
  linux: {
    x64: `${product.name}-linux-x64.AppImage`,
    arm64: `${product.name}-linux-arm64.AppImage`,
  },
};

function desktopFileNameFor(os: SpiritDownloadOs, arch: SpiritDownloadArch): string {
  const fileName = DESKTOP_FILENAMES[os]?.[arch];
  if (!fileName) {
    throw new Error(`Unsupported download target: desktop/${os}/${arch}`);
  }
  return fileName;
}

export function spiritDesktopDownloadUrl(
  os: SpiritDownloadOs,
  arch: SpiritDownloadArch,
  version: "latest" | string = "latest",
): string {
  const key = `desktop/${os}/${arch}/${version}/${desktopFileNameFor(os, arch)}`;
  return new URL(key.split("/").map(encodeURIComponent).join("/"), `${product.downloadOrigin}/`)
    .href;
}

export type SpiritDesktopDownloadOption = {
  id: string;
  os: SpiritDownloadOs;
  arch: SpiritDownloadArch;
  label: string;
  url: string;
};

export const SPIRIT_DESKTOP_DOWNLOAD_OPTIONS: readonly SpiritDesktopDownloadOption[] = [
  {
    id: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    label: "macOS (Apple Silicon)",
    url: spiritDesktopDownloadUrl("darwin", "arm64"),
  },
  {
    id: "darwin-x64",
    os: "darwin",
    arch: "x64",
    label: "macOS (Intel)",
    url: spiritDesktopDownloadUrl("darwin", "x64"),
  },
  {
    id: "windows-x64",
    os: "windows",
    arch: "x64",
    label: "Windows (x64)",
    url: spiritDesktopDownloadUrl("windows", "x64"),
  },
  {
    id: "windows-arm64",
    os: "windows",
    arch: "arm64",
    label: "Windows (ARM64)",
    url: spiritDesktopDownloadUrl("windows", "arm64"),
  },
  {
    id: "linux-x64",
    os: "linux",
    arch: "x64",
    label: "Linux (x64)",
    url: spiritDesktopDownloadUrl("linux", "x64"),
  },
  {
    id: "linux-arm64",
    os: "linux",
    arch: "arm64",
    label: "Linux (ARM64)",
    url: spiritDesktopDownloadUrl("linux", "arm64"),
  },
];
