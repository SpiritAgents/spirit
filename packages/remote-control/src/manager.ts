import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { configFilePath, createConfigStore, type ConfigStore } from "@spiritagent/config";
import { writeFileAtomic } from "@spiritagent/config/atomic-file";

import { normalizeRemoteControlConfig } from "./config.js";
import {
  buildRemoteControlUrl,
  createRemoteControlQrCode,
  createRemoteControlToken,
  hashRemoteControlToken,
  remoteControlDeviceLabel,
} from "./devices.js";
import {
  closeAllRemoteControlConnections,
  closeRemoteControlConnections,
  isRemoteControlDeviceOnline,
} from "./connections.js";
import type {
  RemoteControlConfig,
  RemoteControlDeviceRecord,
  RemoteControlEnrollment,
  RemoteControlRequestMetadata,
  RemoteControlState,
} from "./types.js";

interface RemoteControlManagerOptions {
  dataDir: string;
  onStateChanged?: (state: RemoteControlState) => void;
  onConfirmationRequested?: (pairing: RemoteControlState["pendingPairing"]) => void;
  onDeviceRevoked?: (deviceId: string) => void;
}

export type RemoteControlAccessResult =
  | { code: "OK"; device: Omit<RemoteControlDeviceRecord, "tokenHash"> }
  | { code: "DEVICE_APPROVAL_REQUIRED"; pairingId: string }
  | { code: "TOKEN_REQUIRED" };

const LAST_CONNECTED_PERSIST_INTERVAL_MS = 60_000;

interface CachedDeviceTokenEntry {
  device: RemoteControlDeviceRecord;
  hashBuffer: Buffer;
}

export class RemoteControlManager {
  private readonly store: ConfigStore;
  private readonly configPath: string;
  /** In-memory cache of webHost config keyed by config.json stat signature (mtimeMs:size:ino). */
  private cachedConfig: RemoteControlConfig | undefined;
  private cachedConfigStatKey: string | undefined;
  private cachedDeviceTokens: ReadonlyMap<string, CachedDeviceTokenEntry> | undefined;
  /** Monotonic counter bumped around writes so concurrent reads never cache stale snapshots. */
  private cacheGeneration = 0;
  /** Number of in-flight update() calls and FIFO tail promise to preserve mutation ordering. */
  private activeUpdates = 0;
  private updateChain: Promise<void> = Promise.resolve();
  /** Live /api/events streams reported by remote HTTP host processes: instanceId -> deviceId -> connectionIds. */
  private readonly remoteDeviceConnections = new Map<string, Map<string, Set<string>>>();
  /** Synchronously tracks revoked device IDs to prevent in-flight reportDeviceConnection races. */
  private readonly revokedDeviceIds = new Set<string>();
  /** Incremented synchronously on disable() to invalidate in-flight connect reports. */
  private disableEpoch = 0;

  constructor(private readonly options: RemoteControlManagerOptions) {
    this.store = createConfigStore({ dataDir: options.dataDir });
    this.configPath = configFilePath(options.dataDir);
  }

  async initialize(): Promise<void> {
    const state = await this.read();
    if (state.pendingPairing) {
      await this.update((current) => ({ ...current, pendingPairing: undefined }));
    }
  }

  async getState(): Promise<RemoteControlState> {
    return this.projectWithHostAvailability(await this.read());
  }

  async enable(): Promise<RemoteControlState> {
    return this.update((current) => ({ ...current, enabled: true }));
  }

  async disable(): Promise<RemoteControlState> {
    this.disableEpoch += 1;
    closeAllRemoteControlConnections();
    this.remoteDeviceConnections.clear();
    return this.update((current) => ({
      ...current,
      enabled: false,
      pendingPairing: undefined,
    }));
  }

  async configure(input: { host?: string; port?: number }): Promise<RemoteControlState> {
    return this.update((current) => ({
      ...current,
      ...(input.host?.trim() ? { host: input.host.trim() } : {}),
      ...(input.port !== undefined ? { port: input.port } : {}),
      pendingPairing: undefined,
    }));
  }

  async pair(input: {
    ownerClientId: string;
    origin: string;
    name?: string;
    output?: "svg" | "terminal";
  }): Promise<RemoteControlEnrollment> {
    const state = await this.read();
    if (!state.enabled || !(await this.hostAvailable())) {
      throw new Error("Remote Control requires a running Workbench Host.");
    }
    const pairingId = randomUUID();
    const token = createRemoteControlToken();
    const url = buildRemoteControlUrl(input.origin, token);
    const qrCodeSvg =
      input.output === "svg" ? await createRemoteControlQrCode(url, "svg") : undefined;
    const qrCodeTerminal =
      input.output === "terminal" ? await createRemoteControlQrCode(url, "terminal") : undefined;
    await this.update((current) => ({
      ...current,
      pendingPairing: {
        id: pairingId,
        tokenHash: hashRemoteControlToken(token),
        origin: input.origin,
        ownerClientId: input.ownerClientId,
        createdAt: new Date().toISOString(),
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      },
    }));
    return {
      pairingId,
      token,
      url,
      ...(qrCodeSvg ? { qrCodeSvg } : {}),
      ...(qrCodeTerminal ? { qrCodeTerminal } : {}),
    };
  }

  async requestAccess(
    token: string,
    metadata: Omit<RemoteControlRequestMetadata, "requestedAt"> & { recordConnection?: boolean },
  ): Promise<RemoteControlAccessResult> {
    const tokenHash = hashRemoteControlToken(token);
    const tokenHashBuffer = Buffer.from(tokenHash, "hex");
    const { recordConnection: _recordConnection, ...auditMetadata } = metadata;
    const state = await this.read();
    const cachedTokens = this.getCachedDeviceTokens(state);
    const candidate = cachedTokens.get(tokenHash);
    const device =
      candidate &&
      tokenHashBuffer.length === candidate.hashBuffer.length &&
      timingSafeEqual(tokenHashBuffer, candidate.hashBuffer)
        ? candidate.device
        : undefined;
    if (device) {
      let lastConnectedAt = device.lastConnectedAt;
      let lastUserAgent = device.lastUserAgent;
      let lastIp = device.lastIp;
      if (metadata.recordConnection) {
        const nowMs = Date.now();
        const lastConnectedMs = device.lastConnectedAt
          ? Date.parse(device.lastConnectedAt)
          : Number.NaN;
        const isStale =
          !Number.isFinite(lastConnectedMs) ||
          nowMs - lastConnectedMs >= LAST_CONNECTED_PERSIST_INTERVAL_MS;
        const userAgentChanged = Boolean(
          metadata.userAgent && metadata.userAgent !== device.lastUserAgent,
        );
        const ipChanged = Boolean(metadata.ip && metadata.ip !== device.lastIp);
        if (isStale || userAgentChanged || ipChanged) {
          const nowIso = new Date(nowMs).toISOString();
          await this.update((current) => ({
            ...current,
            devices: current.devices.map((entry) =>
              entry.id === device.id
                ? {
                    ...entry,
                    lastConnectedAt: nowIso,
                    ...(metadata.userAgent ? { lastUserAgent: metadata.userAgent } : {}),
                    ...(metadata.ip ? { lastIp: metadata.ip } : {}),
                  }
                : entry,
            ),
          }));
          lastConnectedAt = nowIso;
          if (metadata.userAgent) lastUserAgent = metadata.userAgent;
          if (metadata.ip) lastIp = metadata.ip;
        }
      }
      return {
        code: "OK",
        device: {
          id: device.id,
          name: device.name,
          createdAt: device.createdAt,
          ...(lastConnectedAt ? { lastConnectedAt } : {}),
          ...(lastUserAgent ? { lastUserAgent } : {}),
          ...(lastIp ? { lastIp } : {}),
        },
      };
    }
    const pending = state.pendingPairing;
    if (pending && safeTokenHashEquals(tokenHash, pending.tokenHash)) {
      if (!pending.request) {
        const request = { ...auditMetadata, requestedAt: new Date().toISOString() };
        await this.update((current) => ({
          ...current,
          ...(current.pendingPairing
            ? {
                pendingPairing: {
                  ...current.pendingPairing,
                  request,
                },
              }
            : {}),
        }));
        this.options.onConfirmationRequested?.(projectPending({ ...pending, request }));
      }
      return { code: "DEVICE_APPROVAL_REQUIRED", pairingId: pending.id };
    }
    return { code: "TOKEN_REQUIRED" };
  }

  async approvePairing(pairingId: string, ownerClientId: string): Promise<RemoteControlState> {
    const state = await this.read();
    const pending = state.pendingPairing;
    if (!pending || pending.id !== pairingId || pending.ownerClientId !== ownerClientId) {
      throw new Error("This pairing request is no longer available.");
    }
    if (!pending.request) throw new Error("No device access request is waiting for approval.");
    const now = new Date().toISOString();
    const device: RemoteControlDeviceRecord = {
      id: randomUUID(),
      tokenHash: pending.tokenHash,
      name: pending.name?.trim() || remoteControlDeviceLabel(pending.request.userAgent),
      ...(pending.name?.trim() ? { customName: true } : {}),
      createdAt: now,
      lastConnectedAt: now,
      ...(pending.request.userAgent ? { lastUserAgent: pending.request.userAgent } : {}),
      ...(pending.request.ip ? { lastIp: pending.request.ip } : {}),
    };
    return this.update((current) => ({
      ...current,
      hasCompletedPairing: true,
      devices: [...current.devices, device],
      pendingPairing: undefined,
    }));
  }

  async rejectPairing(
    pairingId: string,
    ownerClientId: string,
    output?: "svg" | "terminal",
  ): Promise<RemoteControlEnrollment> {
    const state = await this.read();
    const pending = state.pendingPairing;
    if (!pending || pending.id !== pairingId || pending.ownerClientId !== ownerClientId) {
      throw new Error("This pairing request is no longer available.");
    }
    await this.update((current) => ({ ...current, pendingPairing: undefined }));
    return this.pair({
      ownerClientId,
      origin: pending.origin,
      ...(pending.name ? { name: pending.name } : {}),
      ...(output ? { output } : {}),
    });
  }

  async cancelPairing(pairingId: string, ownerClientId: string): Promise<void> {
    if (this.activeUpdates === 0) {
      const preGeneration = this.cacheGeneration;
      const state = await this.read();
      if (
        this.activeUpdates === 0 &&
        this.cacheGeneration === preGeneration &&
        (state.pendingPairing?.id !== pairingId ||
          state.pendingPairing.ownerClientId !== ownerClientId)
      ) {
        return;
      }
    }
    await this.update((current) => ({
      ...current,
      ...(current.pendingPairing?.id === pairingId &&
      current.pendingPairing.ownerClientId === ownerClientId
        ? { pendingPairing: undefined }
        : {}),
    }));
  }

  async cancelOwnerPairing(ownerClientId: string): Promise<void> {
    if (this.activeUpdates === 0) {
      const preGeneration = this.cacheGeneration;
      const state = await this.read();
      if (
        this.activeUpdates === 0 &&
        this.cacheGeneration === preGeneration &&
        state.pendingPairing?.ownerClientId !== ownerClientId
      ) {
        return;
      }
    }
    await this.update((current) => ({
      ...current,
      ...(current.pendingPairing?.ownerClientId === ownerClientId
        ? { pendingPairing: undefined }
        : {}),
    }));
  }

  async renameDevice(deviceId: string, name: string): Promise<RemoteControlState> {
    if (!name.trim()) throw new Error("Device name is required.");
    return this.update((current) => ({
      ...current,
      devices: current.devices.map((device) =>
        device.id === deviceId ? { ...device, name: name.trim(), customName: true } : device,
      ),
    }));
  }

  async revokeDevice(deviceId: string): Promise<RemoteControlState> {
    this.revokedDeviceIds.add(deviceId);
    closeRemoteControlConnections(deviceId);
    this.clearTrackedDeviceConnections(deviceId);
    const next = await this.update((current) => ({
      ...current,
      devices: current.devices.filter((device) => device.id !== deviceId),
    }));
    this.options.onDeviceRevoked?.(deviceId);
    return next;
  }

  async reportDeviceConnection(input: {
    instanceId: string;
    deviceId: string;
    connectionId: string;
    connected: boolean;
  }): Promise<{ active: boolean }> {
    const instanceId = input.instanceId.trim();
    const deviceId = input.deviceId.trim();
    const connectionId = input.connectionId.trim();
    if (!instanceId || !deviceId || !connectionId) {
      return { active: false };
    }

    if (input.connected) {
      if (this.revokedDeviceIds.has(deviceId)) {
        return { active: false };
      }
      const epoch = this.disableEpoch;
      const config = await this.read();
      // Re-check synchronously after await so a concurrent revokeDevice/disable cannot be undone.
      if (this.revokedDeviceIds.has(deviceId) || this.disableEpoch !== epoch) {
        return { active: false };
      }
      const exists = config.enabled && config.devices.some((device) => device.id === deviceId);
      if (!exists) {
        return { active: false };
      }
      const wasOnline = this.hasTrackedDeviceConnection(deviceId);
      let byDevice = this.remoteDeviceConnections.get(instanceId);
      if (!byDevice) {
        byDevice = new Map();
        this.remoteDeviceConnections.set(instanceId, byDevice);
      }
      let connections = byDevice.get(deviceId);
      if (!connections) {
        connections = new Set();
        byDevice.set(deviceId, connections);
      }
      connections.add(connectionId);
      if (!wasOnline) {
        const state = await this.projectWithHostAvailability(await this.read());
        if (
          this.revokedDeviceIds.has(deviceId) ||
          this.disableEpoch !== epoch ||
          !state.enabled ||
          !state.devices.some((device) => device.id === deviceId)
        ) {
          return { active: false };
        }
        this.options.onStateChanged?.(state);
      }
      return {
        active: !this.revokedDeviceIds.has(deviceId) && this.disableEpoch === epoch,
      };
    }

    const wasOnline = this.hasTrackedDeviceConnection(deviceId);
    const byDevice = this.remoteDeviceConnections.get(instanceId);
    const connections = byDevice?.get(deviceId);
    if (connections) {
      connections.delete(connectionId);
      if (connections.size === 0) {
        byDevice?.delete(deviceId);
      }
      if (byDevice?.size === 0) {
        this.remoteDeviceConnections.delete(instanceId);
      }
    }
    const isNowOnline = this.hasTrackedDeviceConnection(deviceId);
    if (wasOnline && !isNowOnline) {
      this.options.onStateChanged?.(await this.projectWithHostAvailability(await this.read()));
    }
    return { active: false };
  }

  async registerHost(instanceId: string, pid: number, host: string, port: number): Promise<void> {
    const path = hostLeasePath(this.options.dataDir);
    const existing = await readHostLease(path);
    const wasAvailable = await this.hostAvailable();
    if (
      existing?.instanceId === instanceId &&
      existing.pid === pid &&
      existing.host === host &&
      existing.port === port
    ) {
      // Heartbeats keep the lease fresh without producing a remote.updated feedback loop.
      await writeFileAtomic(
        path,
        JSON.stringify({
          ...existing,
          heartbeatAt: Date.now(),
        }),
      );
      if (!wasAvailable) {
        this.options.onStateChanged?.(await this.getState());
      }
      return;
    }
    if (wasAvailable) {
      if (existing?.instanceId !== instanceId) {
        throw new Error("Remote Control Host is already running.");
      }
    }
    // A new host instance is taking over; drop any stale connections tracked under dead instances.
    for (const trackedInstanceId of this.remoteDeviceConnections.keys()) {
      if (trackedInstanceId !== instanceId) {
        this.remoteDeviceConnections.delete(trackedInstanceId);
      }
    }
    await writeFileAtomic(
      path,
      JSON.stringify({
        instanceId,
        pid,
        host,
        port,
        startedAt: Date.now(),
        heartbeatAt: Date.now(),
      }),
    );
    this.options.onStateChanged?.(await this.getState());
  }

  async unregisterHost(instanceId: string): Promise<void> {
    this.remoteDeviceConnections.delete(instanceId);
    const current = await readHostLease(hostLeasePath(this.options.dataDir));
    if (current?.instanceId !== instanceId) return;
    await rm(hostLeasePath(this.options.dataDir), { force: true });
    this.options.onStateChanged?.(await this.getState());
  }

  private hasTrackedDeviceConnection(deviceId: string): boolean {
    for (const byDevice of this.remoteDeviceConnections.values()) {
      if ((byDevice.get(deviceId)?.size ?? 0) > 0) {
        return true;
      }
    }
    return false;
  }

  private clearTrackedDeviceConnections(deviceId: string): void {
    for (const [instanceId, byDevice] of this.remoteDeviceConnections.entries()) {
      byDevice.delete(deviceId);
      if (byDevice.size === 0) {
        this.remoteDeviceConnections.delete(instanceId);
      }
    }
  }

  private async hostAvailable(): Promise<boolean> {
    try {
      const lease = await readHostLease(hostLeasePath(this.options.dataDir));
      if (!lease) {
        return false;
      }
      if (Date.now() - lease.heartbeatAt > 30_000) {
        return false;
      }
      try {
        process.kill(lease.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EPERM") {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private async readConfigStatKey(): Promise<string> {
    try {
      const info = await stat(this.configPath);
      return `${info.mtimeMs}:${info.size}:${info.ino}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return "ENOENT";
      }
      return "";
    }
  }

  private setCachedConfig(config: RemoteControlConfig, statKey: string): void {
    this.cachedConfig = config;
    this.cachedConfigStatKey = statKey;
    this.cachedDeviceTokens = buildDeviceTokenIndex(config.devices);
  }

  private getCachedDeviceTokens(
    config: RemoteControlConfig,
  ): ReadonlyMap<string, CachedDeviceTokenEntry> {
    if (this.cachedConfig === config && this.cachedDeviceTokens) {
      return this.cachedDeviceTokens;
    }
    const tokens = buildDeviceTokenIndex(config.devices);
    if (this.cachedConfig === config) {
      this.cachedDeviceTokens = tokens;
    }
    return tokens;
  }

  private invalidateCache(): void {
    this.cacheGeneration += 1;
    this.cachedConfig = undefined;
    this.cachedConfigStatKey = undefined;
    this.cachedDeviceTokens = undefined;
  }

  private async read(): Promise<RemoteControlConfig> {
    const preGeneration = this.cacheGeneration;
    const preStatKey = await this.readConfigStatKey();
    if (
      preStatKey &&
      this.cachedConfig &&
      this.cachedConfigStatKey === preStatKey &&
      this.cacheGeneration === preGeneration
    ) {
      return this.cachedConfig;
    }
    const config = await this.store.readSection("webHost", normalizeRemoteControlConfig);
    const postStatKey = await this.readConfigStatKey();
    if (
      preStatKey &&
      postStatKey &&
      preStatKey === postStatKey &&
      this.cacheGeneration === preGeneration
    ) {
      this.setCachedConfig(config, postStatKey);
    }
    return config;
  }

  private async update(
    mutate: (current: RemoteControlConfig) => RemoteControlConfig,
  ): Promise<RemoteControlState> {
    const previous = this.updateChain;
    let releaseCurrent!: () => void;
    this.updateChain = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    this.activeUpdates += 1;
    try {
      await previous;
      if (this.activeUpdates === 1) {
        const preGeneration = this.cacheGeneration;
        const current = await this.read();
        if (this.activeUpdates === 1 && this.cacheGeneration === preGeneration) {
          const preview = normalizeRemoteControlConfig(mutate(current));
          if (remoteControlConfigsEqual(current, preview)) {
            return this.projectWithHostAvailability(current);
          }
        }
      }

      this.invalidateCache();
      let changed = false;
      const next = await this.store.updateSection(
        "webHost",
        normalizeRemoteControlConfig,
        (latest) => {
          const mutated = normalizeRemoteControlConfig(mutate(latest));
          if (!remoteControlConfigsEqual(latest, mutated)) {
            changed = true;
          }
          return mutated;
        },
      );
      this.invalidateCache();
      const state = await this.projectWithHostAvailability(next);
      if (changed) {
        this.options.onStateChanged?.(state);
      }
      return state;
    } finally {
      this.activeUpdates -= 1;
      releaseCurrent();
    }
  }

  private async projectWithHostAvailability(
    config: RemoteControlConfig,
  ): Promise<RemoteControlState> {
    const available = await this.hostAvailable();
    return {
      ...projectState(
        config,
        (deviceId) =>
          isRemoteControlDeviceOnline(deviceId) ||
          (available && this.hasTrackedDeviceConnection(deviceId)),
      ),
      hostAvailable: available,
    };
  }
}

function hostLeasePath(dataDir: string): string {
  return join(dataDir, "server", "remote-control-host.json");
}

async function readHostLease(path: string): Promise<
  | {
      instanceId: string;
      pid: number;
      host: string;
      port: number;
      startedAt: number;
      heartbeatAt: number;
    }
  | undefined
> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

function projectState(
  config: RemoteControlConfig,
  isOnline: (deviceId: string) => boolean,
): Omit<RemoteControlState, "hostAvailable"> {
  return {
    enabled: config.enabled,
    host: config.host,
    port: config.port,
    hasCompletedPairing: config.hasCompletedPairing,
    devices: config.devices.map((device) => ({
      id: device.id,
      name: device.name,
      ...(device.customName ? { customName: true } : {}),
      createdAt: device.createdAt,
      ...(device.lastConnectedAt ? { lastConnectedAt: device.lastConnectedAt } : {}),
      ...(device.lastUserAgent ? { lastUserAgent: device.lastUserAgent } : {}),
      ...(device.lastIp ? { lastIp: device.lastIp } : {}),
      status: isOnline(device.id) ? "online" : "offline",
    })),
    ...(config.pendingPairing ? { pendingPairing: projectPending(config.pendingPairing) } : {}),
  };
}

function projectPending(
  pending: NonNullable<RemoteControlConfig["pendingPairing"]>,
): RemoteControlState["pendingPairing"] {
  return {
    id: pending.id,
    origin: pending.origin,
    ownerClientId: pending.ownerClientId,
    createdAt: pending.createdAt,
    ...(pending.name ? { name: pending.name } : {}),
    ...(pending.request ? { request: pending.request } : {}),
  };
}

function buildDeviceTokenIndex(
  devices: readonly RemoteControlDeviceRecord[],
): Map<string, CachedDeviceTokenEntry> {
  const index = new Map<string, CachedDeviceTokenEntry>();
  for (const device of devices) {
    index.set(device.tokenHash, {
      device,
      hashBuffer: Buffer.from(device.tokenHash, "hex"),
    });
  }
  return index;
}

function remoteControlConfigsEqual(a: RemoteControlConfig, b: RemoteControlConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    a.host !== b.host ||
    a.port !== b.port ||
    a.hasCompletedPairing !== b.hasCompletedPairing ||
    a.devices.length !== b.devices.length
  ) {
    return false;
  }
  for (let i = 0; i < a.devices.length; i += 1) {
    const da = a.devices[i]!;
    const db = b.devices[i]!;
    if (
      da.id !== db.id ||
      da.tokenHash !== db.tokenHash ||
      da.name !== db.name ||
      da.customName !== db.customName ||
      da.createdAt !== db.createdAt ||
      da.lastConnectedAt !== db.lastConnectedAt ||
      da.lastUserAgent !== db.lastUserAgent ||
      da.lastIp !== db.lastIp
    ) {
      return false;
    }
  }
  const pa = a.pendingPairing;
  const pb = b.pendingPairing;
  if (pa === pb) {
    return true;
  }
  if (!pa || !pb) {
    return false;
  }
  if (
    pa.id !== pb.id ||
    pa.tokenHash !== pb.tokenHash ||
    pa.origin !== pb.origin ||
    pa.ownerClientId !== pb.ownerClientId ||
    pa.createdAt !== pb.createdAt ||
    pa.name !== pb.name
  ) {
    return false;
  }
  const ra = pa.request;
  const rb = pb.request;
  if (ra === rb) {
    return true;
  }
  if (!ra || !rb) {
    return false;
  }
  return ra.requestedAt === rb.requestedAt && ra.userAgent === rb.userAgent && ra.ip === rb.ip;
}

function safeTokenHashEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
