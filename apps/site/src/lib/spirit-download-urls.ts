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
