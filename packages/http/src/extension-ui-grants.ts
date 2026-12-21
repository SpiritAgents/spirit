import { randomBytes } from "node:crypto";

import type { DesktopExtensionPageKind } from "@spiritagent/api/types";
import type { ExtensionUiProtocolRequest } from "@spiritagent/extensions/ui-protocol";

export const DEFAULT_EXTENSION_UI_GRANT_TTL_MS = 15 * 60 * 1000;
export const EXTENSION_UI_SCOPED_PREFIX = "/api/extension-ui/s/";

export type ExtensionUiGrantScope =
  | {
      kind: DesktopExtensionPageKind;
      extensionId: string;
      contributionId: string;
      instanceId: string;
    }
  | {
      kind: "tab-icon";
      extensionId: string;
      iconPath: string;
    };

export interface ExtensionUiGrant {
  readonly token: string;
  readonly deviceId: string;
  readonly scope: ExtensionUiGrantScope;
  readonly expiresAt: number;
}

export class ExtensionUiGrantRegistry {
  private readonly grantsByToken = new Map<string, ExtensionUiGrant>();
  private readonly tokensByDevice = new Map<string, Set<string>>();
  /** Lower bound on the earliest `expiresAt` among live grants; allows O(1) skip when nothing is expired. */
  private nextExpiryAt = Number.POSITIVE_INFINITY;
  private maxExpiresAt = Number.NEGATIVE_INFINITY;
  /** True while insertion order in `grantsByToken` is non-decreasing by `expiresAt`. */
  private isInsertionOrderSorted = true;

  constructor(private readonly defaultTtlMs = DEFAULT_EXTENSION_UI_GRANT_TTL_MS) {}

  mint(
    deviceId: string,
    scope: ExtensionUiGrantScope,
    options?: { ttlMs?: number; channelId?: string; now?: number },
  ): { token: string; url: string; expiresAt: number } {
    const now = options?.now ?? Date.now();
    if (this.grantsByToken.size > 0 && now >= this.nextExpiryAt) {
      this.pruneExpired(now);
    }

    const token = randomBytes(24).toString("base64url");
    const ttlMs = options?.ttlMs ?? this.defaultTtlMs;
    const expiresAt = now + ttlMs;
    const grant: ExtensionUiGrant = { token, deviceId, scope, expiresAt };
    this.grantsByToken.set(token, grant);

    if (expiresAt < this.maxExpiresAt) {
      this.isInsertionOrderSorted = false;
    } else {
      this.maxExpiresAt = expiresAt;
    }
    if (expiresAt < this.nextExpiryAt) {
      this.nextExpiryAt = expiresAt;
    }

    let deviceTokens = this.tokensByDevice.get(deviceId);
    if (!deviceTokens) {
      deviceTokens = new Set<string>();
      this.tokensByDevice.set(deviceId, deviceTokens);
    }
    deviceTokens.add(token);

    return {
      token,
      url: buildScopedExtensionUiUrl(token, scope, options?.channelId),
      expiresAt,
    };
  }

  getValid(token: string, now = Date.now()): ExtensionUiGrant | undefined {
    const grant = this.grantsByToken.get(token);
    if (!grant) {
      return undefined;
    }
    if (grant.expiresAt <= now) {
      this.deleteToken(grant);
      return undefined;
    }
    return grant;
  }

  revokeDevice(deviceId: string): void {
    const tokens = this.tokensByDevice.get(deviceId);
    if (!tokens) {
      return;
    }
    this.tokensByDevice.delete(deviceId);
    for (const token of tokens) {
      this.grantsByToken.delete(token);
    }
    if (this.grantsByToken.size === 0) {
      this.resetExpiryTracking();
    }
  }

  revokeUnlisted(allowedDeviceIds: ReadonlySet<string>): void {
    for (const deviceId of this.tokensByDevice.keys()) {
      if (!allowedDeviceIds.has(deviceId)) {
        this.revokeDevice(deviceId);
      }
    }
  }

  revokeAll(): void {
    this.grantsByToken.clear();
    this.tokensByDevice.clear();
    this.resetExpiryTracking();
  }

  private pruneExpired(now: number): void {
    if (this.isInsertionOrderSorted) {
      for (const grant of this.grantsByToken.values()) {
        if (grant.expiresAt <= now) {
          this.deleteToken(grant);
        } else {
          this.nextExpiryAt = grant.expiresAt;
          return;
        }
      }
      this.resetExpiryTracking();
      return;
    }

    let minRemaining = Number.POSITIVE_INFINITY;
    let maxRemaining = Number.NEGATIVE_INFINITY;
    let prevExpiresAt = Number.NEGATIVE_INFINITY;
    let sorted = true;
    for (const grant of this.grantsByToken.values()) {
      if (grant.expiresAt <= now) {
        this.deleteToken(grant);
      } else {
        if (grant.expiresAt < prevExpiresAt) {
          sorted = false;
        }
        prevExpiresAt = grant.expiresAt;
        if (grant.expiresAt < minRemaining) {
          minRemaining = grant.expiresAt;
        }
        if (grant.expiresAt > maxRemaining) {
          maxRemaining = grant.expiresAt;
        }
      }
    }
    if (this.grantsByToken.size === 0) {
      this.resetExpiryTracking();
      return;
    }
    this.nextExpiryAt = minRemaining;
    this.maxExpiresAt = maxRemaining;
    this.isInsertionOrderSorted = sorted;
  }

  private resetExpiryTracking(): void {
    this.nextExpiryAt = Number.POSITIVE_INFINITY;
    this.maxExpiresAt = Number.NEGATIVE_INFINITY;
    this.isInsertionOrderSorted = true;
  }

  private deleteToken(grant: ExtensionUiGrant): void {
    this.grantsByToken.delete(grant.token);
    const deviceTokens = this.tokensByDevice.get(grant.deviceId);
    deviceTokens?.delete(grant.token);
    if (deviceTokens?.size === 0) {
      this.tokensByDevice.delete(grant.deviceId);
    }
    if (this.grantsByToken.size === 0) {
      this.resetExpiryTracking();
    }
  }
}

export function buildScopedExtensionUiUrl(
  token: string,
  scope: ExtensionUiGrantScope,
  channelId?: string,
): string {
  if (scope.kind === "tab-icon") {
    const encodedIconPath = scope.iconPath.split("/").map(encodeURIComponent).join("/");
    return `${EXTENSION_UI_SCOPED_PREFIX}${token}/tab-icon/${encodeURIComponent(scope.extensionId)}/${encodedIconPath}`;
  }
  const basePath = `${EXTENSION_UI_SCOPED_PREFIX}${token}/${scope.kind}/${encodeURIComponent(scope.extensionId)}/${encodeURIComponent(scope.contributionId)}/${encodeURIComponent(scope.instanceId)}/index.html`;
  return channelId ? `${basePath}?channelId=${encodeURIComponent(channelId)}` : basePath;
}

export function matchesExtensionUiGrantScope(
  grant: ExtensionUiGrant,
  request: ExtensionUiProtocolRequest,
): boolean {
  if (request.kind === "page-runtime") {
    return grant.scope.kind !== "tab-icon";
  }
  if (request.kind === "page" || request.kind === "view" || request.kind === "tab") {
    return (
      grant.scope.kind === request.kind &&
      grant.scope.extensionId === request.extensionId &&
      grant.scope.contributionId === request.contributionId &&
      grant.scope.instanceId === request.instanceId
    );
  }
  if (request.kind === "tab-icon") {
    return (
      grant.scope.kind === "tab-icon" &&
      grant.scope.extensionId === request.extensionId &&
      grant.scope.iconPath === request.iconPath
    );
  }
  return false;
}
