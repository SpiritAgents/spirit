import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished, vi } from "vitest";

import { localizedTestPackage } from "@spiritagent/extension-toolkit/test-localization";

export async function createExtensionWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "spirit-extensions-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return { spiritDataDir: join(root, "data"), preparedRoot: join(root, "packages") };
}

export interface ExtensionPackageSpec {
  name: string;
  displayName?: string;
  sourceId?: string;
  version?: string;
  manifest?: Record<string, unknown>;
  messages?: Record<string, Record<string, unknown>>;
  mainCode?: string;
  files?: Record<string, string>;
}

export function preparedExtensionFiles({
  name,
  displayName = name,
  sourceId = "personal",
  version = "1.0.0",
  manifest = {},
  messages,
  mainCode,
  files,
}: ExtensionPackageSpec): Record<string, string> {
  const declared = { supportedHosts: ["desktop"], ...manifest };
  // Explicit catalogs must preserve the exact manifest payload, including invalid keys.
  const localized = messages
    ? {
        defaultLocale: "en-US",
        messages,
        displayName: { message: "metadata.displayName" },
        description: { message: "metadata.description" },
        manifest: declared,
      }
    : localizedTestPackage(displayName, `${displayName} extension.`, declared);
  return {
    "package.json": JSON.stringify({
      name,
      version,
      main: mainCode === undefined ? undefined : "index.mjs",
    }),
    ".spirit/extension.json": JSON.stringify({
      schemaVersion: 1,
      name,
      version,
      sourceId,
      ...localized,
    }),
    ...(mainCode === undefined ? {} : { "index.mjs": mainCode }),
    ...files,
  };
}

export async function writePreparedExtension(dir: string, spec: ExtensionPackageSpec) {
  for (const [relativePath, contents] of Object.entries(preparedExtensionFiles(spec))) {
    const target = join(dir, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  return dir;
}

export function createExecutionGate() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  return {
    entered,
    release,
    wait: vi.fn(() => {
      enter();
      return gate;
    }),
  };
}
