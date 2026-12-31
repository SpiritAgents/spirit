import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { RemoteControlAccessResult } from "@spiritagent/remote-control";
import { readJsonBody, writeCors, writeJson } from "./http-io.js";
import { requireObject, requireString } from "./payload-decoders.js";
import type { DesktopWebHostRevocationEvent } from "./web-host-state.js";

export const MEDIA_PREFIX = "/api/host/media/";
const MAX_VIDEO_GRANTS = 256;
const VIDEO_IDLE_MS = 15 * 60_000;

interface Preview {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  stream?: Readable;
}

export type OpenMediaPreview = (
  filePath: string,
  kind: "image" | "image/download" | "video",
  range?: string,
) => Promise<Preview | undefined>;

type CheckAccess = (token: string) => Promise<RemoteControlAccessResult>;

interface PendingAccess {
  revoked: Set<string>;
  allowed?: Set<string>;
}

interface VideoGrant {
  filePath: string;
  host: string;
  deviceId: string;
  deviceToken: string;
  expiresAt: number;
  timer?: NodeJS.Timeout;
  streams: number;
}

// A video element cannot attach Authorization. Keep the credential on the host and
// authorize each seek against the issuing device, not the current request's bearer.
export class MediaPreviewRoutes {
  private disposed = false;
  private readonly pending = new Set<PendingAccess>();
  private readonly grants = new Map<string, VideoGrant>();
  private readonly active = new Map<ServerResponse, string>();

  constructor(private readonly open?: OpenMediaPreview) {}

  dispose(): void {
    this.disposed = true;
    this.revoke({ kind: "all" });
  }

  revoke(event: DesktopWebHostRevocationEvent): void {
    const revoked = (deviceId: string) =>
      event.kind === "all" ||
      (event.kind === "device" && event.deviceId === deviceId) ||
      (event.kind === "unlisted" && !event.allowedDeviceIds.has(deviceId));
    // The device ID arrives with the RPC result. A later allowlist must not undo
    // an earlier revocation while that result is still in flight.
    for (const pending of this.pending) {
      if (pending.allowed) {
        for (const id of pending.allowed) {
          if (revoked(id)) pending.allowed.delete(id);
        }
      } else if (event.kind === "device") {
        pending.revoked.add(event.deviceId);
      } else {
        pending.allowed = new Set(event.kind === "all" ? [] : event.allowedDeviceIds);
      }
    }
    for (const [id, grant] of this.grants) {
      if (revoked(grant.deviceId)) this.remove(id);
    }
    // Revocation also stops an in-flight download or playback that won't seek again.
    for (const [response, deviceId] of this.active) {
      if (revoked(deviceId)) response.destroy();
    }
  }

  private track(response: ServerResponse, deviceId: string): void {
    this.active.set(response, deviceId);
    response.once("close", () => this.active.delete(response));
  }

  private remove(id: string): void {
    const grant = this.grants.get(id);
    if (grant) clearTimeout(grant.timer);
    this.grants.delete(id);
  }

  private renew(id: string, grant: VideoGrant, streamResponse?: ServerResponse): void {
    if (streamResponse) {
      grant.streams++;
      streamResponse.once("close", () => {
        grant.streams--;
        if (grant.streams === 0 && this.grants.get(id) === grant) this.renew(id, grant);
      });
    }
    clearTimeout(grant.timer);
    if (grant.streams > 0) {
      grant.expiresAt = Infinity;
      grant.timer = undefined;
    } else {
      grant.expiresAt = Date.now() + VIDEO_IDLE_MS;
      grant.timer = setTimeout(() => this.remove(id), VIDEO_IDLE_MS).unref();
    }
    this.grants.delete(id);
    this.grants.set(id, grant);
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    token: string | undefined,
    check: CheckAccess,
  ): Promise<void> {
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    const fail = async (status: number) => {
      if (!response.destroyed)
        await writeJson(request, response, status, { error: "Media unavailable." });
    };
    if (this.disposed) return fail(401);
    const host = request.headers.host;
    const site = request.headers["sec-fetch-site"];
    if (!host || (site !== undefined && site !== "same-origin") || !writeCors(request, response))
      return fail(403);

    if (!request.url?.startsWith(MEDIA_PREFIX)) return fail(404);
    const route = request.url.slice(MEDIA_PREFIX.length);
    const playback = /^video\/([\w-]{32})$/u.exec(route);
    if (playback) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.setHeader("Allow", "GET, HEAD");
        return fail(405);
      }
      const id = playback[1];
      const grant = this.grants.get(id);
      if (!grant || grant.host !== host || grant.expiresAt <= Date.now()) return fail(401);
      const access = await check(grant.deviceToken).catch(() => undefined);
      if (access?.code !== "OK" || access.device.id !== grant.deviceId) {
        this.remove(id);
        return fail(401);
      }
      if (this.grants.get(id) !== grant || response.destroyed) return fail(401);
      this.track(response, grant.deviceId);
      const preview = await this.open?.(grant.filePath, "video", request.headers.range);
      if (!preview) return fail(404);
      if (response.destroyed || this.grants.get(id) !== grant || grant.expiresAt <= Date.now()) {
        preview.stream?.destroy();
        return fail(401);
      }
      if (preview.status !== 416) {
        this.renew(id, grant, request.method === "GET" && preview.stream ? response : undefined);
      }
      return sendPreview(request, response, preview);
    }

    if (route !== "image" && route !== "video" && route !== "image/download") return fail(404);
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return fail(405);
    }
    if (!token) return fail(401);
    const pending: PendingAccess = { revoked: new Set() };
    this.pending.add(pending);
    let access: RemoteControlAccessResult;
    try {
      access = await check(token);
    } catch {
      return fail(401);
    } finally {
      this.pending.delete(pending);
    }
    if (access.code !== "OK") return fail(access.code === "DEVICE_APPROVAL_REQUIRED" ? 403 : 401);
    const deviceId = access.device.id;
    if (pending.revoked.has(deviceId) || (pending.allowed && !pending.allowed.has(deviceId))) {
      return fail(401);
    }
    if (response.destroyed) return;
    this.track(response, deviceId);
    const filePath = requireString(requireObject(await readJsonBody(request)), "filePath", {
      nonEmpty: true,
    });
    if (response.destroyed) return;
    const preview = await this.open?.(filePath, route);
    if (response.destroyed) {
      preview?.stream?.destroy();
      return;
    }
    if (!preview) return fail(404);
    if (route !== "video") {
      response.setHeader("Content-Disposition", "attachment");
      return sendPreview(request, response, preview);
    }

    // Probe with the same validator as playback, without buffering or retaining the file.
    preview.stream?.destroy();
    if (this.grants.size >= MAX_VIDEO_GRANTS) this.remove(this.grants.keys().next().value!);
    const id = randomBytes(24).toString("base64url");
    this.renew(id, {
      filePath,
      host,
      deviceId,
      deviceToken: token,
      expiresAt: 0,
      streams: 0,
    });
    await writeJson(request, response, 200, { grant: id });
  }
}

async function sendPreview(request: IncomingMessage, response: ServerResponse, preview: Preview) {
  response.writeHead(preview.status, preview.headers);
  if (!preview.stream || request.method === "HEAD") {
    preview.stream?.destroy();
    response.end();
    return;
  }
  try {
    await pipeline(preview.stream, response);
  } catch {
    // A seek can cancel a previous range after headers have already been sent.
    response.destroy();
  }
}
