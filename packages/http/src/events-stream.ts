import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants as zlibConstants, createGzip, type Gzip } from "node:zlib";

import { diffLiveSnapshots } from "@spiritagent/api/live-update";
import type { DesktopConversationDelta, DesktopSnapshot } from "@spiritagent/api/types";

import { acceptsEncoding, withHttpSandboxUrl, writeJson } from "./http-io.js";
import { isJsonObject } from "./payload-decoders.js";
import { registerDesktopWebHostDeviceConnection } from "./web-host-state.js";

export const DEFAULT_EVENTS_STREAM_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

export interface SharedEventDeltaCache {
  prev?: DesktopSnapshot;
  next?: DesktopSnapshot;
  delta?: DesktopConversationDelta;
  /** Pre-serialized JSON of `delta` without its trailing `}` so per-client `seq` can be appended without re-running JSON.stringify. */
  deltaJsonPrefix?: string;
}

export interface EventsStreamAuthHooks {
  onConnectionChanged?(event: {
    deviceId: string;
    connectionId: string;
    connected: boolean;
  }): Promise<{ active: boolean } | void>;
}

function isDesktopSnapshotLike(value: unknown): value is DesktopSnapshot {
  return (
    isJsonObject(value) &&
    typeof value.sessionListRevision === "number" &&
    isJsonObject(value.conversation) &&
    Array.isArray(value.conversation.messages)
  );
}

function buildDeltaJsonPrefix(delta: DesktopConversationDelta): string | undefined {
  if ("seq" in delta) {
    return undefined;
  }
  const serialized = JSON.stringify(delta);
  return serialized.endsWith("}") ? serialized.slice(0, -1) : undefined;
}

export async function handleEventsStreamRequest({
  request,
  response,
  deviceId,
  auth,
  subscribeHostUpdates,
  subscribeWorkspaceToolTabsUpdates,
  subscribeExtensionPageEvents,
  sandboxUrl,
  sharedDeltaCache,
  maxBufferedBytes = DEFAULT_EVENTS_STREAM_MAX_BUFFERED_BYTES,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  deviceId: string;
  auth: EventsStreamAuthHooks;
  subscribeHostUpdates?: (listener: (snapshot: unknown) => void) => () => void;
  subscribeWorkspaceToolTabsUpdates?: (
    listener: (windowId: string, snapshot: unknown) => void,
  ) => () => void;
  subscribeExtensionPageEvents?: (listener: (event: unknown) => void) => () => void;
  sandboxUrl?: string;
  sharedDeltaCache: SharedEventDeltaCache;
  maxBufferedBytes?: number;
}): Promise<void> {
  if (!subscribeHostUpdates) {
    await writeJson(request, response, 404, { error: "Host updates are unavailable." });
    return;
  }

  const connectionId = randomUUID();
  let closed = false;
  let unregisterConnection = () => {};
  let unsubscribe = () => {};
  let unsubscribeToolTabs = () => {};
  let unsubscribePageEvents = () => {};
  let reportedConnected = false;
  let onStreamClosed: (() => void) | undefined;

  let gzipStream: Gzip | undefined;

  const closeStream = () => {
    if (closed) {
      return;
    }
    closed = true;
    unregisterConnection();
    unsubscribe();
    unsubscribeToolTabs();
    unsubscribePageEvents();
    if (gzipStream && !gzipStream.destroyed) {
      gzipStream.destroy();
    }
    if (reportedConnected) {
      reportedConnected = false;
      void auth
        .onConnectionChanged?.({ deviceId, connectionId, connected: false })
        .catch(() => undefined);
    }
    onStreamClosed?.();
  };

  const forceCloseResponse = () => {
    closeStream();
    if (!response.writableEnded) {
      response.end();
    }
    if (!response.destroyed) {
      response.destroy();
    }
  };

  const evictSlowConsumer = () => {
    closeStream();
    if (!response.destroyed) {
      response.destroy();
    }
    if (response.socket && !response.socket.destroyed) {
      response.socket.destroy();
    }
  };

  unregisterConnection = registerDesktopWebHostDeviceConnection(deviceId, forceCloseResponse);
  if (closed) {
    return;
  }

  if (auth.onConnectionChanged) {
    const status = await auth
      .onConnectionChanged({ deviceId, connectionId, connected: true })
      .catch(() => undefined);
    if (closed) {
      if (status?.active === true) {
        void auth
          .onConnectionChanged({ deviceId, connectionId, connected: false })
          .catch(() => undefined);
      }
      return;
    }
    if (status?.active === false) {
      forceCloseResponse();
      return;
    }
    reportedConnected = true;
  }

  const useGzipStream = acceptsEncoding(request, "gzip");
  const streamHeaders: Record<string, string> = {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    ...(useGzipStream ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" } : {}),
  };
  response.writeHead(200, streamHeaders);
  if (useGzipStream) {
    gzipStream = createGzip({ level: 1 });
    gzipStream.on("error", () => {
      forceCloseResponse();
    });
    gzipStream.pipe(response);
    gzipStream.write("\n");
    gzipStream.flush(zlibConstants.Z_SYNC_FLUSH);
  } else {
    response.write("\n");
  }

  const getBufferedBytes = () =>
    (gzipStream ? gzipStream.writableLength + gzipStream.readableLength : 0) +
    response.writableLength;

  const writeRawLine = (line: string) => {
    if (closed || response.destroyed || response.writableEnded) {
      return;
    }
    if (maxBufferedBytes > 0) {
      const buffered = getBufferedBytes();
      if (
        buffered > maxBufferedBytes ||
        (buffered + line.length * 3 > maxBufferedBytes &&
          buffered + Buffer.byteLength(line, "utf8") > maxBufferedBytes)
      ) {
        evictSlowConsumer();
        return;
      }
    }
    if (gzipStream) {
      if (!gzipStream.destroyed && !gzipStream.writableEnded) {
        gzipStream.write(line);
        gzipStream.flush(zlibConstants.Z_SYNC_FLUSH);
      }
    } else {
      response.write(line);
    }
  };
  const writeStreamEvent = (payload: unknown) => {
    writeRawLine(`${JSON.stringify(payload)}\n`);
  };

  let lastSentSnapshot: DesktopSnapshot | undefined;
  let eventSeq = 0;

  if (closed) {
    return;
  }

  unsubscribe = subscribeHostUpdates((snapshot) => {
    if (!isDesktopSnapshotLike(snapshot)) {
      writeStreamEvent(withHttpSandboxUrl(snapshot, sandboxUrl));
      return;
    }
    const nextSeq = (eventSeq += 1);
    if (lastSentSnapshot) {
      let delta: DesktopConversationDelta | undefined;
      let deltaJsonPrefix: string | undefined;
      if (sharedDeltaCache.prev === lastSentSnapshot && sharedDeltaCache.next === snapshot) {
        delta = sharedDeltaCache.delta;
        deltaJsonPrefix = sharedDeltaCache.deltaJsonPrefix;
      } else {
        delta = diffLiveSnapshots(lastSentSnapshot, snapshot);
        deltaJsonPrefix = delta ? buildDeltaJsonPrefix(delta) : undefined;
        sharedDeltaCache.prev = lastSentSnapshot;
        sharedDeltaCache.next = snapshot;
        sharedDeltaCache.delta = delta;
        sharedDeltaCache.deltaJsonPrefix = deltaJsonPrefix;
      }
      lastSentSnapshot = snapshot;
      if (delta) {
        if (deltaJsonPrefix !== undefined) {
          writeRawLine(
            deltaJsonPrefix === "{"
              ? `{"seq":${nextSeq}}\n`
              : `${deltaJsonPrefix},"seq":${nextSeq}}\n`,
          );
        } else {
          writeStreamEvent({ ...delta, seq: nextSeq });
        }
        return;
      }
    } else {
      lastSentSnapshot = snapshot;
    }
    writeStreamEvent({
      kind: "full",
      seq: nextSeq,
      snapshot: withHttpSandboxUrl(snapshot, sandboxUrl),
    });
  });
  if (closed) {
    unsubscribe();
    unsubscribe = () => {};
    return;
  }

  if (subscribeWorkspaceToolTabsUpdates) {
    unsubscribeToolTabs = subscribeWorkspaceToolTabsUpdates((windowId, snapshot) => {
      writeStreamEvent({ kind: "workspace-tool-tabs", windowId, snapshot });
    });
    if (closed) {
      unsubscribeToolTabs();
      unsubscribeToolTabs = () => {};
      return;
    }
  }
  if (subscribeExtensionPageEvents) {
    unsubscribePageEvents = subscribeExtensionPageEvents((event) => {
      writeStreamEvent({ kind: "extension-page-event", event });
    });
    if (closed) {
      unsubscribePageEvents();
      unsubscribePageEvents = () => {};
      return;
    }
  }

  await new Promise<void>((resolve) => {
    const finish = () => {
      onStreamClosed = undefined;
      closeStream();
      resolve();
    };
    onStreamClosed = finish;
    if (closed || response.destroyed || response.writableEnded) {
      finish();
      return;
    }
    response.once("close", finish);
    request.once("aborted", finish);
  });
}
