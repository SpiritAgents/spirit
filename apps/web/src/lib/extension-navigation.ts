import type { DesktopExtensionDesktopPage, DesktopExtensionListItem } from "@spiritagent/api/types";

export type ExtensionPageTarget = {
  extensionId: string;
  contributionId: string;
  route?: string;
};

export type ExtensionPageLocation = Required<ExtensionPageTarget>;

export interface ExtensionPageDescriptor extends Omit<DesktopExtensionDesktopPage, "id"> {
  extensionId: string;
  contributionId: string;
  version: string;
  installedAtUnixMs?: number;
  capabilities: readonly string[];
}

export function extensionPageKey({ extensionId, contributionId }: ExtensionPageTarget): string {
  return JSON.stringify([extensionId, contributionId]);
}

export function listExtensionPages(
  extensions: readonly DesktopExtensionListItem[],
): ExtensionPageDescriptor[] {
  return extensions.flatMap((extension) =>
    extension.enabled &&
    extension.desktopPages?.length &&
    extension.supportedHosts.includes("desktop")
      ? extension.desktopPages.map(({ id, name, path, icon }) => ({
          extensionId: extension.id,
          contributionId: id,
          name,
          path,
          icon,
          version: extension.version,
          installedAtUnixMs: extension.installedAtUnixMs,
          capabilities: extension.requestedCapabilities ?? [],
        }))
      : [],
  );
}

/** In-renderer navigation only; extension pages reach this through their validated page bridge. */
export const OPEN_EXTENSION_DETAILS_EVENT = "spirit-open-extension-details";

export function openExtensionDetails(extensionId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_EXTENSION_DETAILS_EVENT, { detail: { extensionId } }));
}
