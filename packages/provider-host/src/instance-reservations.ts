import { randomUUID } from "node:crypto";

import type {
  ExtensionSpiritConfigFile,
  ProviderInstanceConfigEntry,
} from "@spiritagent/config/provider-config";

export type InstanceIdReservationKind = "connect" | "auth";

interface InstanceIdReservationEntry {
  readonly token: string;
  readonly instanceId: string;
  readonly extensionId: string;
  readonly providerId: string;
  readonly kind: InstanceIdReservationKind;
  readonly createdAtUnixMs: number;
  /** True only after an `"auth"` session finishes and is ready to be committed by connect. */
  readyForConnect: boolean;
  /** True while async cancel or expiry cleanup is running; blocks claims and reallocation. */
  releasing: boolean;
  expiresAtUnixMs?: number;
  /** Async cleanup invoked when an expired uncommitted `"auth"` reservation is evicted. */
  onExpireCleanup?: () => Promise<void>;
  /** Pending cleanup promise so acquisitions wait for expired cleanup before reusing the ID. */
  pendingCleanup?: Promise<void>;
  /** Set while a `connectProviderInstance` call is actively committing an `"auth"` reservation. */
  inFlightConnectToken?: string;
}

export type ConnectInstanceAcquisition =
  | {
      readonly kind: "reconnect";
      readonly instanceId: string;
      readonly existingEntry: ProviderInstanceConfigEntry;
      readonly preConfig: ExtensionSpiritConfigFile;
    }
  | {
      readonly kind: "new-connect";
      readonly instanceId: string;
      readonly reservationToken: string;
      readonly preConfig: ExtensionSpiritConfigFile;
    }
  | {
      readonly kind: "claim-auth";
      readonly instanceId: string;
      readonly authToken: string;
      readonly connectToken: string;
      readonly preConfig: ExtensionSpiritConfigFile;
    };

export type AuthInstanceAcquisition =
  | {
      readonly kind: "existing";
      readonly instanceId: string;
      readonly existingEntry: ProviderInstanceConfigEntry;
    }
  | {
      readonly kind: "reserved";
      readonly instanceId: string;
      readonly reservationToken: string;
    };

export interface AcquireInstanceOptions {
  instanceId?: string;
  extensionId: string;
  providerId: string;
  requestedSlug?: string;
  loadPersistedConfig: () => Promise<ExtensionSpiritConfigFile>;
  allocate: (existingIds: Iterable<string>, baseId: string, requestedSlug?: string) => string;
}

function assertMatchingProviderOwner(
  instanceId: string,
  existing: Pick<ProviderInstanceConfigEntry, "extensionId" | "provider">,
  expectedExtensionId: string,
  expectedProviderId: string,
): void {
  if (existing.extensionId !== expectedExtensionId || existing.provider !== expectedProviderId) {
    throw new Error(
      `Provider instance "${instanceId}" belongs to "${existing.extensionId}/${existing.provider}", not "${expectedExtensionId}/${expectedProviderId}".`,
    );
  }
}

/**
 * Coordinates in-flight provider instance ID reservations across concurrent `connectProviderInstance`
 * and `ProviderAuthorizationOrchestrator` flows without holding the global config write lock across
 * network calls or user authorization.
 */
export class ProviderInstanceIdReservations {
  private readonly now: () => number;
  private readonly byInstanceId = new Map<string, InstanceIdReservationEntry>();
  private queue: Promise<void> = Promise.resolve();

  constructor(now: () => number) {
    this.now = now;
  }

  private async serialize<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Evicts expired reservations with no in-flight commit. When an expired `"auth"` reservation
   * registered an async cleanup callback (e.g. deleting uncommitted keyring slots), the entry stays
   * non-claimable and reserved in `byInstanceId` until cleanup completes.
   */
  evictExpired(): void {
    const now = this.now();
    for (const [instanceId, entry] of this.byInstanceId) {
      if (
        entry.releasing ||
        entry.inFlightConnectToken !== undefined ||
        entry.expiresAtUnixMs === undefined ||
        now < entry.expiresAtUnixMs
      ) {
        continue;
      }
      if (!entry.onExpireCleanup) {
        this.byInstanceId.delete(instanceId);
        continue;
      }
      entry.releasing = true;
      entry.readyForConnect = false;
      const cleanupFn = entry.onExpireCleanup;
      delete entry.onExpireCleanup;
      entry.pendingCleanup = Promise.resolve()
        .then(() => cleanupFn())
        .catch(() => {
          // Best-effort cleanup of expired uncommitted credentials.
        })
        .finally(() => {
          if (this.byInstanceId.get(instanceId)?.token === entry.token) {
            this.byInstanceId.delete(instanceId);
          }
        });
    }
  }

  private async awaitPendingExpiredCleanups(): Promise<void> {
    this.evictExpired();
    const pending: Promise<void>[] = [];
    for (const entry of this.byInstanceId.values()) {
      if (entry.pendingCleanup !== undefined) {
        pending.push(entry.pendingCleanup);
      }
    }
    if (pending.length > 0) {
      await Promise.all(pending);
    }
  }

  /**
   * Atomically determines whether a connect request is reconnecting an existing instance,
   * committing a completed auth-reserved new instance, or reserving a fresh instance ID.
   */
  async acquireForConnect(options: AcquireInstanceOptions): Promise<ConnectInstanceAcquisition> {
    return this.serialize(async () => {
      await this.awaitPendingExpiredCleanups();
      // Snapshot active reservations before reading config.json so a concurrent commit+release
      // cannot slip between the config read and the reservation table check.
      const reservedBefore = new Set<string>(this.byInstanceId.keys());
      let preConfig = await options.loadPersistedConfig();
      this.evictExpired();

      if (options.instanceId !== undefined) {
        let existingEntry = preConfig.providers.find((entry) => entry.id === options.instanceId);
        if (
          existingEntry === undefined &&
          !this.byInstanceId.has(options.instanceId) &&
          reservedBefore.has(options.instanceId)
        ) {
          preConfig = await options.loadPersistedConfig();
          existingEntry = preConfig.providers.find((entry) => entry.id === options.instanceId);
        }
        if (existingEntry !== undefined) {
          assertMatchingProviderOwner(
            options.instanceId,
            existingEntry,
            options.extensionId,
            options.providerId,
          );
          return {
            kind: "reconnect",
            instanceId: existingEntry.id,
            existingEntry,
            preConfig,
          };
        }

        const existingReservation = this.byInstanceId.get(options.instanceId);
        if (existingReservation !== undefined) {
          if (
            existingReservation.kind === "auth" &&
            existingReservation.readyForConnect &&
            !existingReservation.releasing &&
            existingReservation.extensionId === options.extensionId &&
            existingReservation.providerId === options.providerId
          ) {
            if (existingReservation.inFlightConnectToken !== undefined) {
              throw new Error(
                `Provider instance "${options.instanceId}" is already being connected.`,
              );
            }
            const connectToken = randomUUID();
            existingReservation.inFlightConnectToken = connectToken;
            return {
              kind: "claim-auth",
              instanceId: existingReservation.instanceId,
              authToken: existingReservation.token,
              connectToken,
              preConfig,
            };
          }
          throw new Error(
            `Provider instance "${options.instanceId}" is already reserved by another in-flight operation.`,
          );
        }

        const reservationToken = randomUUID();
        this.byInstanceId.set(options.instanceId, {
          token: reservationToken,
          instanceId: options.instanceId,
          extensionId: options.extensionId,
          providerId: options.providerId,
          kind: "connect",
          createdAtUnixMs: this.now(),
          readyForConnect: false,
          releasing: false,
        });
        return {
          kind: "new-connect",
          instanceId: options.instanceId,
          reservationToken,
          preConfig,
        };
      }

      const taken = new Set<string>(reservedBefore);
      for (const entry of preConfig.providers) {
        taken.add(entry.id);
      }
      for (const id of this.byInstanceId.keys()) {
        taken.add(id);
      }
      const allocatedId = options.allocate(taken, options.providerId, options.requestedSlug);
      const reservationToken = randomUUID();
      this.byInstanceId.set(allocatedId, {
        token: reservationToken,
        instanceId: allocatedId,
        extensionId: options.extensionId,
        providerId: options.providerId,
        kind: "connect",
        createdAtUnixMs: this.now(),
        readyForConnect: false,
        releasing: false,
      });
      return {
        kind: "new-connect",
        instanceId: allocatedId,
        reservationToken,
        preConfig,
      };
    });
  }

  /**
   * Atomically resolves an authorization session's target instance ID, either targeting an existing
   * persisted instance or reserving a new instance ID until commit, failure, cancellation, or TTL.
   */
  async acquireForAuth(options: AcquireInstanceOptions): Promise<AuthInstanceAcquisition> {
    return this.serialize(async () => {
      await this.awaitPendingExpiredCleanups();
      const reservedBefore = new Set<string>(this.byInstanceId.keys());
      let preConfig = await options.loadPersistedConfig();
      this.evictExpired();

      if (options.instanceId !== undefined) {
        let existingEntry = preConfig.providers.find((entry) => entry.id === options.instanceId);
        if (
          existingEntry === undefined &&
          !this.byInstanceId.has(options.instanceId) &&
          reservedBefore.has(options.instanceId)
        ) {
          preConfig = await options.loadPersistedConfig();
          existingEntry = preConfig.providers.find((entry) => entry.id === options.instanceId);
        }
        if (existingEntry !== undefined) {
          assertMatchingProviderOwner(
            options.instanceId,
            existingEntry,
            options.extensionId,
            options.providerId,
          );
          return {
            kind: "existing",
            instanceId: existingEntry.id,
            existingEntry,
          };
        }

        if (this.byInstanceId.has(options.instanceId)) {
          throw new Error(
            `Provider instance "${options.instanceId}" is already reserved by another in-flight operation.`,
          );
        }

        const reservationToken = randomUUID();
        this.byInstanceId.set(options.instanceId, {
          token: reservationToken,
          instanceId: options.instanceId,
          extensionId: options.extensionId,
          providerId: options.providerId,
          kind: "auth",
          createdAtUnixMs: this.now(),
          readyForConnect: false,
          releasing: false,
        });
        return {
          kind: "reserved",
          instanceId: options.instanceId,
          reservationToken,
        };
      }

      const taken = new Set<string>(reservedBefore);
      for (const entry of preConfig.providers) {
        taken.add(entry.id);
      }
      for (const id of this.byInstanceId.keys()) {
        taken.add(id);
      }
      const allocatedId = options.allocate(taken, options.providerId, options.requestedSlug);
      const reservationToken = randomUUID();
      this.byInstanceId.set(allocatedId, {
        token: reservationToken,
        instanceId: allocatedId,
        extensionId: options.extensionId,
        providerId: options.providerId,
        kind: "auth",
        createdAtUnixMs: this.now(),
        readyForConnect: false,
        releasing: false,
      });
      return {
        kind: "reserved",
        instanceId: allocatedId,
        reservationToken,
      };
    });
  }

  /**
   * Marks an owned `"auth"` reservation as completed and claimable by `connectProviderInstance`,
   * arming its TTL expiration and optional async cleanup callback for uncommitted secrets.
   */
  markAuthCompleted(
    instanceId: string,
    token: string,
    expiresAtUnixMs: number,
    onExpireCleanup?: () => Promise<void>,
  ): void {
    const entry = this.byInstanceId.get(instanceId);
    if (!entry || entry.token !== token || entry.releasing) {
      return;
    }
    entry.readyForConnect = true;
    entry.expiresAtUnixMs = expiresAtUnixMs;
    if (onExpireCleanup !== undefined) {
      entry.onExpireCleanup = onExpireCleanup;
    } else {
      delete entry.onExpireCleanup;
    }
  }

  /**
   * Transitions an owned reservation into a non-claimable releasing state while async teardown runs.
   * Returns `true` iff this call claimed teardown ownership; caller MUST call `finishRelease` in `finally`.
   */
  beginRelease(instanceId: string, token: string): boolean {
    const entry = this.byInstanceId.get(instanceId);
    if (
      !entry ||
      entry.token !== token ||
      entry.releasing ||
      entry.inFlightConnectToken !== undefined
    ) {
      return false;
    }
    entry.releasing = true;
    entry.readyForConnect = false;
    delete entry.onExpireCleanup;
    return true;
  }

  /** Removes a reservation previously marked releasing by `beginRelease`. */
  finishRelease(instanceId: string, token: string): void {
    const entry = this.byInstanceId.get(instanceId);
    if (entry && entry.token === token) {
      this.byInstanceId.delete(instanceId);
    }
  }

  /**
   * Synchronously releases an owned reservation when no commit or async teardown is in flight.
   * Returns `true` iff this call removed the reservation.
   */
  release(instanceId: string, token: string): boolean {
    const entry = this.byInstanceId.get(instanceId);
    if (
      !entry ||
      entry.token !== token ||
      entry.releasing ||
      entry.inFlightConnectToken !== undefined
    ) {
      return false;
    }
    this.byInstanceId.delete(instanceId);
    return true;
  }

  /**
   * Finalizes an in-flight connect claim on an `"auth"` reservation.
   * When `committed` is true, the reservation is consumed and removed; otherwise only the
   * in-flight connect claim is cleared so the caller may retry while the auth reservation is live.
   */
  releaseConnectClaim(
    instanceId: string,
    authToken: string,
    connectToken: string,
    committed: boolean,
  ): void {
    const entry = this.byInstanceId.get(instanceId);
    if (!entry || entry.token !== authToken || entry.inFlightConnectToken !== connectToken) {
      return;
    }
    if (committed) {
      this.byInstanceId.delete(instanceId);
    } else {
      delete entry.inFlightConnectToken;
      this.evictExpired();
    }
  }

  clear(): void {
    this.byInstanceId.clear();
  }
}
