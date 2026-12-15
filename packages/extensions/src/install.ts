import { Buffer } from "node:buffer";
import { existsSync, type Dirent } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { unzipSync } from "fflate";
import { EXTENSION_DUMP_FILE_NAME, parseExtensionDumpText } from "@spiritagent/extension-toolkit";
import { SPIRIT_DIR_NAME } from "@spiritagent/instructions/storage";

import { clearBuiltInExtensionRemoved, noteBuiltInExtensionRemoved } from "./built-in/state.js";
import { resolveExtensionContextLocale } from "./localization.js";
import {
  assertSafeRelativePath,
  normalizeArchivePath,
  readInstalledExtensionDump,
  readInstalledExtensionSecretState,
  readPreparedExtensionManifestDirectory,
} from "./manifest/parse.js";
import {
  composeExtensionId,
  installSourceForSourceId,
  type HostInstalledExtension,
  type ImportExtensionArchiveRequest,
  type InstallPreparedExtensionDirectoryRequest,
} from "./manifest/types.js";
import { removePersonalRegistryEntry } from "./marketplace/personal.js";
import {
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  PERSONAL_MARKETPLACE_SOURCE_ID,
} from "./marketplace/types.js";
import { loadExtensionRegistry, updateExtensionRegistry } from "./registry.js";
import { deleteExtensionSecretSlots } from "./settings-secrets.js";
import {
  loadToggleState,
  resolveExtensionPaths,
  saveToggleState,
  SUPPORTED_EXTENSION_HOST_KINDS,
  type ExtensionManagementContext,
  type ExtensionPaths,
} from "./storage.js";

const TEMP_DIR_PREFIX = "spirit-extension-";

interface ExtensionManifestIndexCacheEntry {
  cacheKey: string;
  extensions: readonly HostInstalledExtension[];
}

const extensionManifestIndexCache = new Map<string, ExtensionManifestIndexCacheEntry>();

/** Clear cached installed-extension listings for a specific extensionsDir (or all dirs when omitted). */
export function invalidateExtensionManifestCache(extensionsDir?: string): void {
  if (!extensionsDir) {
    extensionManifestIndexCache.clear();
    return;
  }
  const normalized = path.resolve(extensionsDir);
  for (const key of extensionManifestIndexCache.keys()) {
    if (key.startsWith(`${normalized}\0`)) {
      extensionManifestIndexCache.delete(key);
    }
  }
}

async function readPathMtimeSignature(filePath: string): Promise<string> {
  try {
    const info = await stat(filePath);
    return `${info.mtimeMs}:${info.size}:${info.mode}`;
  } catch {
    return "-1";
  }
}

async function buildExtensionListCacheKey(
  paths: ExtensionPaths,
  locale: string | undefined,
): Promise<{ bucketKey: string; cacheKey: string }> {
  const normalizedDir = path.resolve(paths.extensionsDir);
  const [registrySig, stateSig, dirSig] = await Promise.all([
    readPathMtimeSignature(paths.extensionsIndexFile),
    readPathMtimeSignature(paths.extensionsStateFile),
    readPathMtimeSignature(paths.extensionsDir),
  ]);
  const sourceEntries = await readdir(paths.extensionsDir, { withFileTypes: true }).catch(
    () => [] as Dirent[],
  );
  const sourceDirs = sourceEntries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, "en"));
  const sourceSigs = await Promise.all(
    sourceDirs.map(async (name) => {
      const sourceDir = path.join(paths.extensionsDir, name);
      const sourceSig = await readPathMtimeSignature(sourceDir);
      let childEntries: Dirent[];
      try {
        childEntries = await readdir(sourceDir, { withFileTypes: true });
      } catch {
        return `${name}=${sourceSig}:unreadable`;
      }
      const extNames = childEntries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right, "en"));
      const dumpSigs = await Promise.all(
        extNames.map(async (extName) => {
          const dumpPath = path.join(sourceDir, extName, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME);
          return `${extName}:${await readPathMtimeSignature(dumpPath)}`;
        }),
      );
      return `${name}=${sourceSig}[${dumpSigs.join(";")}]`;
    }),
  );
  const normalizedLocale = locale ?? "";
  return {
    bucketKey: `${normalizedDir}\0${normalizedLocale}`,
    cacheKey: `${normalizedDir}\0${normalizedLocale}\0${registrySig}\0${stateSig}\0${dirSig}\0${sourceSigs.join(",")}`,
  };
}

export async function ensureExtensionDirectories(paths: ExtensionPaths): Promise<void> {
  await mkdir(paths.extensionsDir, { recursive: true });
  await mkdir(paths.extensionStateDir, { recursive: true });
  await mkdir(path.dirname(paths.extensionsIndexFile), { recursive: true });
}

export async function listInstalledExtensions(
  context: ExtensionManagementContext,
): Promise<readonly HostInstalledExtension[]> {
  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);

  const locale = resolveExtensionContextLocale(context.locale);
  const { bucketKey, cacheKey } = await buildExtensionListCacheKey(paths, locale);
  const cached = extensionManifestIndexCache.get(bucketKey);
  if (cached && cached.cacheKey === cacheKey) {
    return cached.extensions;
  }

  const registryEntries = await loadExtensionRegistry(paths.extensionsIndexFile);
  const toggleState = await loadToggleState(paths.extensionsStateFile);
  const enabledOverrides = toggleState.enabledOverrides ?? {};
  const installed: HostInstalledExtension[] = [];

  // Install layout: extensions/<sourceId>/<name>/ — same-name
  // extensions from different sources coexist without overwriting each other.
  const sourceEntries = await readdir(paths.extensionsDir, { withFileTypes: true });
  for (const sourceEntry of sourceEntries) {
    if (!sourceEntry.isDirectory() || sourceEntry.name.startsWith(".")) {
      continue;
    }
    const sourceDir = path.join(paths.extensionsDir, sourceEntry.name);
    let nameEntries: Dirent[];
    try {
      nameEntries = await readdir(sourceDir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        continue;
      }
      throw error;
    }
    for (const nameEntry of nameEntries) {
      if (!nameEntry.isDirectory() || nameEntry.name.startsWith(".")) {
        continue;
      }

      const relativePath = `${sourceEntry.name}/${nameEntry.name}`;
      const directoryPath = path.join(sourceDir, nameEntry.name);
      const dumpPath = path.join(directoryPath, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME);
      if (!existsSync(dumpPath)) {
        continue;
      }

      try {
        const manifest = await readInstalledExtensionDump(dumpPath, directoryPath, locale);
        const registryEntry = registryEntries.get(manifest.id);
        const installedAtUnixMs =
          registryEntry?.installedAtUnixMs ?? Math.trunc((await stat(directoryPath)).mtimeMs);

        installed.push({
          id: manifest.id,
          sourceId: manifest.sourceId,
          relativePath,
          manifest,
          directoryPath,
          manifestPath: dumpPath,
          installedAtUnixMs,
          enabled: enabledOverrides[manifest.id] ?? true,
          ...(registryEntry?.archiveFileName
            ? { archiveFileName: registryEntry.archiveFileName }
            : {}),
          ...(registryEntry?.contentHash ? { contentHash: registryEntry.contentHash } : {}),
          installSource: installSourceForSourceId(manifest.sourceId),
        });
      } catch (error) {
        const loadError = error instanceof Error ? error.message : String(error);
        const fallbackId = composeExtensionId(sourceEntry.name, nameEntry.name);
        context.logger?.error(`[extension:${fallbackId}] failed to load installed manifest`, error);
        const registryEntry = registryEntries.get(fallbackId);
        const installedAtUnixMs =
          registryEntry?.installedAtUnixMs ?? Math.trunc((await stat(directoryPath)).mtimeMs);

        installed.push({
          id: fallbackId,
          sourceId: sourceEntry.name,
          relativePath,
          manifest: {
            schemaVersion: 1,
            id: fallbackId,
            sourceId: sourceEntry.name,
            name: nameEntry.name,
            displayName: nameEntry.name,
            version: "0.0.0",
            description: loadError,
            supportedHosts: [...SUPPORTED_EXTENSION_HOST_KINDS],
            ...(registryEntry?.secretSlots?.length
              ? { secretSlots: [...registryEntry.secretSlots] }
              : {}),
          },
          directoryPath,
          manifestPath: dumpPath,
          installedAtUnixMs,
          enabled: false,
          loadError,
          ...(registryEntry?.archiveFileName
            ? { archiveFileName: registryEntry.archiveFileName }
            : {}),
          ...(registryEntry?.contentHash ? { contentHash: registryEntry.contentHash } : {}),
          installSource: installSourceForSourceId(sourceEntry.name),
        });
      }
    }
  }

  installed.sort((left, right) => {
    const byName = left.manifest.displayName.localeCompare(
      right.manifest.displayName,
      locale ?? "en-US",
    );
    if (byName !== 0) {
      return byName;
    }
    return left.id.localeCompare(right.id, "en");
  });

  extensionManifestIndexCache.set(bucketKey, { cacheKey, extensions: installed });
  return installed;
}

export async function requireInstalledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<HostInstalledExtension> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const installed = await listInstalledExtensions(context);
  const target = installed.find((item) => item.id === normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }
  return target;
}

export async function requireEnabledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<HostInstalledExtension> {
  const target = await requireInstalledExtension(context, id);
  if (target.loadError) {
    throw new Error(`The extension failed to load: ${target.id} (${target.loadError})`);
  }
  if (!target.enabled) {
    throw new Error(`The extension is disabled: ${target.id}`);
  }
  return target;
}

export async function importExtensionArchive(
  context: ExtensionManagementContext,
  request: ImportExtensionArchiveRequest,
): Promise<HostInstalledExtension> {
  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);

  const archiveBuffer = Buffer.from(request.archiveBase64, "base64");
  if (archiveBuffer.length === 0) {
    throw new Error("The extension ZIP is empty.");
  }

  const extracted = unzipSync(new Uint8Array(archiveBuffer));
  const normalizedExtracted = new Map(
    Object.entries(extracted).map(([entryName, content]) => [
      normalizeArchivePath(entryName),
      content,
    ]),
  );
  // ZIP layout = install directory layout: content plus `.spirit/extension.json`.
  const dumpEntryName = resolveManifestArchivePath(Object.keys(extracted));
  const contentRoot = archiveContentRootForDumpPath(dumpEntryName);
  const dumpRaw = Buffer.from(normalizedExtracted.get(dumpEntryName) ?? []).toString("utf8");
  // Structural validation; the deep declaration parse runs during install.
  parseExtensionDumpText(dumpRaw);

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
  const stagingDirectory = path.join(tempDirectory, "content");

  try {
    await mkdir(stagingDirectory, { recursive: true });

    for (const [entryName, content] of normalizedExtracted) {
      const relativePath = resolveArchiveRelativePath(entryName, contentRoot);
      if (!relativePath) {
        continue;
      }

      const targetFilePath = path.join(stagingDirectory, ...relativePath.split("/"));
      await mkdir(path.dirname(targetFilePath), { recursive: true });
      await writeFile(targetFilePath, Buffer.from(content));
    }

    // ZIP import is a self-declared side channel: route through the Personal
    // registry (index upsert + install from the Personal source).
    // `await` is required: the finally block deletes the staging directory.
    const { importPreparedDirectoryToPersonal } = await import("./marketplace/import-zip.js");
    return await importPreparedDirectoryToPersonal(context, {
      preparedDirectoryPath: stagingDirectory,
      ...(request.fileName?.trim() ? { fileName: request.fileName.trim() } : {}),
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

export async function installPreparedExtensionDirectory(
  context: ExtensionManagementContext,
  request: InstallPreparedExtensionDirectoryRequest,
): Promise<HostInstalledExtension> {
  const preparedDirectoryPath = request.preparedDirectoryPath.trim();
  if (!preparedDirectoryPath) {
    throw new Error("The prepared extension directory must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);

  const manifest = await readPreparedExtensionManifestDirectory(preparedDirectoryPath);
  const relativePath = `${manifest.sourceId}/${manifest.name}`;
  const sourceDirectory = path.join(paths.extensionsDir, manifest.sourceId);
  const targetDirectory = path.join(paths.extensionsDir, relativePath);

  // Load registry BEFORE touching disk so a corrupt extensions.json fails loudly
  // instead of being overwritten with a partial map.
  const registryEntries = await loadExtensionRegistry(paths.extensionsIndexFile);
  const replaceExisting = request.replaceExisting === true;
  if (!replaceExisting && (existsSync(targetDirectory) || registryEntries.has(manifest.id))) {
    throw new Error(`The extension already exists; remove it before importing: ${manifest.id}`);
  }
  let previousSecretState: { id: string; secretSlots: string[] } | undefined;
  const existingDumpPath = path.join(targetDirectory, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME);
  if (replaceExisting && existsSync(existingDumpPath)) {
    try {
      previousSecretState = await readInstalledExtensionSecretState(existingDumpPath);
    } catch (error) {
      // Allow replaceExisting installs to self-heal a corrupt installed dump while still
      // cleaning up any secret slots recorded in extensions.json.
      context.logger?.error(
        `[extension:${manifest.id}] failed to read previous secret state before replacement`,
        error,
      );
      const recordedSlots = registryEntries.get(manifest.id)?.secretSlots;
      if (recordedSlots?.length) {
        previousSecretState = { id: manifest.id, secretSlots: [...recordedSlots] };
      }
    }
  }

  if (manifest.main) {
    const mainFilePath = path.join(preparedDirectoryPath, ...manifest.main.split("/"));
    if (!existsSync(mainFilePath)) {
      throw new Error(`The extension main file does not exist: ${manifest.main}`);
    }
  }

  if (manifest.icon) {
    const iconFilePath = path.join(preparedDirectoryPath, ...manifest.icon.split("/"));
    if (!existsSync(iconFilePath)) {
      throw new Error(`The extension icon file does not exist: ${manifest.icon}`);
    }
  }

  await mkdir(sourceDirectory, { recursive: true });
  const stagingRoot = await mkdtemp(path.join(sourceDirectory, ".stage-"));
  const stagedDirectory = path.join(stagingRoot, manifest.name);
  const backupDirectory = path.join(
    sourceDirectory,
    `.backup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );
  const hadExistingDirectory = replaceExisting && existsSync(targetDirectory);
  let renamedExisting = false;
  let movedIntoPlace = false;
  let updateApplied = false;

  try {
    await cp(preparedDirectoryPath, stagedDirectory, {
      recursive: true,
      force: false,
      errorOnExist: true,
    });

    if (hadExistingDirectory) {
      await rename(targetDirectory, backupDirectory);
      renamedExisting = true;
    }

    await rename(stagedDirectory, targetDirectory);
    movedIntoPlace = true;

    if (previousSecretState) {
      const removedSlots = previousSecretState.secretSlots.filter(
        (key) => !(manifest.secretSlots ?? []).includes(key),
      );
      // Keep the old package restorable until cleanup finishes so a failed
      // keyring operation can be retried from the old manifest.
      await deleteExtensionSecretSlots(context, previousSecretState.id, removedSlots);
    }
    updateApplied = true;
  } catch (error) {
    if (renamedExisting) {
      if (movedIntoPlace) {
        await rm(targetDirectory, { recursive: true, force: true });
      }
      if (existsSync(backupDirectory)) {
        await rename(backupDirectory, targetDirectory);
        renamedExisting = false;
      }
    } else if (!hadExistingDirectory) {
      await rm(targetDirectory, { recursive: true, force: true });
    }
    throw error;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
    if (updateApplied && renamedExisting && existsSync(backupDirectory)) {
      await rm(backupDirectory, { recursive: true, force: true });
    }
  }

  const previousInstalledAtUnixMs = registryEntries.get(manifest.id)?.installedAtUnixMs ?? 0;
  const installedAtUnixMs = Math.max(Date.now(), previousInstalledAtUnixMs + 1);
  const contentHash = request.contentHash?.trim() || undefined;
  await updateExtensionRegistry(paths.extensionsIndexFile, (entries) => {
    entries.set(manifest.id, {
      id: manifest.id,
      relativePath,
      installedAtUnixMs,
      ...(request.fileName?.trim() ? { archiveFileName: request.fileName.trim() } : {}),
      ...(contentHash ? { contentHash } : {}),
      ...(manifest.secretSlots?.length ? { secretSlots: [...manifest.secretSlots] } : {}),
    });
  });
  invalidateExtensionManifestCache(paths.extensionsDir);

  const toggleState = await loadToggleState(paths.extensionsStateFile);
  if (manifest.sourceId === BUILT_IN_MARKETPLACE_SOURCE_ID) {
    await clearBuiltInExtensionRemoved(context.spiritDataDir, manifest.id);
  }
  return {
    id: manifest.id,
    sourceId: manifest.sourceId,
    relativePath,
    manifest,
    directoryPath: targetDirectory,
    manifestPath: path.join(targetDirectory, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME),
    installedAtUnixMs,
    enabled: toggleState.enabledOverrides?.[manifest.id] ?? true,
    ...(request.fileName?.trim() ? { archiveFileName: request.fileName.trim() } : {}),
    ...(contentHash ? { contentHash } : {}),
    installSource: installSourceForSourceId(manifest.sourceId),
  };
}

export async function removeInstalledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<void> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);
  const installed = await listInstalledExtensions(context);
  const target = installed.find((item) => item.id === normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }

  const secretSlots = new Set(target.manifest.secretSlots ?? []);
  if (target.loadError && existsSync(target.manifestPath)) {
    try {
      const recovered = await readInstalledExtensionSecretState(target.manifestPath);
      for (const slot of recovered.secretSlots) {
        secretSlots.add(slot);
      }
    } catch {
      // Registry-recorded secretSlots (carried on the fallback manifest) still cover unparseable dumps.
    }
  }
  await deleteExtensionSecretSlots(context, target.id, [...secretSlots]);
  await rm(target.directoryPath, { recursive: true, force: true });
  await updateExtensionRegistry(paths.extensionsIndexFile, (entries) => {
    entries.delete(normalizedId);
  });

  const toggleState = await loadToggleState(paths.extensionsStateFile);
  if (toggleState.enabledOverrides?.[normalizedId] !== undefined) {
    const enabledOverrides = { ...toggleState.enabledOverrides };
    delete enabledOverrides[normalizedId];
    await saveToggleState(paths.extensionsStateFile, { enabledOverrides });
  }

  if (target.sourceId === BUILT_IN_MARKETPLACE_SOURCE_ID) {
    await noteBuiltInExtensionRemoved(context.spiritDataDir, normalizedId);
  }

  // Personal entries are a ZIP-import byproduct whose lifecycle is bound to
  // the install state: uninstalling deletes the registry record along with its
  // content copy.
  if (target.sourceId === PERSONAL_MARKETPLACE_SOURCE_ID) {
    await removePersonalRegistryEntry(context.spiritDataDir, target.manifest.name);
  }
  invalidateExtensionManifestCache(paths.extensionsDir);
}

export async function setExtensionEnabled(
  context: ExtensionManagementContext,
  id: string,
  enabled: boolean,
): Promise<void> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);
  const installed = await listInstalledExtensions(context);
  const target = installed.find((item) => item.id === normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }
  if (enabled && target.loadError) {
    throw new Error(`Cannot enable extension ${normalizedId}: ${target.loadError}`);
  }

  const state = await loadToggleState(paths.extensionsStateFile);
  const enabledOverrides = { ...state.enabledOverrides };
  if (enabled) {
    delete enabledOverrides[normalizedId];
  } else {
    enabledOverrides[normalizedId] = false;
  }
  await saveToggleState(paths.extensionsStateFile, { enabledOverrides });
  invalidateExtensionManifestCache(paths.extensionsDir);
}

function resolveManifestArchivePath(entryNames: readonly string[]): string {
  const dumpSuffix = `${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}`;
  const candidates = entryNames.filter((entryName) => {
    const normalized = normalizeArchivePath(entryName);
    return normalized.endsWith(`/${dumpSuffix}`) || normalized === dumpSuffix;
  });

  if (candidates.length === 0) {
    throw new Error(`The extension ZIP is missing ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`);
  }

  if (candidates.length > 1) {
    throw new Error(
      `The extension ZIP contains multiple ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`,
    );
  }

  const dumpPath = candidates[0];
  if (!dumpPath) {
    throw new Error(`The extension ZIP is missing ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`);
  }

  return normalizeArchivePath(dumpPath);
}

/**
 * Content root of a ZIP dump entry: the dump lives at
 * `<contentRoot>/.spirit/extension.json`, so the root is two levels up.
 */
function archiveContentRootForDumpPath(dumpEntryName: string): string {
  const normalized = normalizeArchivePath(dumpEntryName);
  const suffix = `${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}`;
  if (normalized === suffix) {
    return "";
  }
  return normalized.slice(0, normalized.length - suffix.length - 1);
}

function resolveArchiveRelativePath(entryName: string, contentRoot: string): string | undefined {
  const normalizedEntryName = normalizeArchivePath(entryName);
  if (contentRoot && !normalizedEntryName.startsWith(`${contentRoot}/`)) {
    return undefined;
  }

  const relativePath = contentRoot
    ? normalizedEntryName.slice(contentRoot.length + 1)
    : normalizedEntryName;

  if (!relativePath || relativePath.endsWith("/")) {
    return undefined;
  }

  assertSafeRelativePath(relativePath, "archive entry");
  return relativePath;
}
