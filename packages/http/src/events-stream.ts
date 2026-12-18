import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants as zlibConstants, createGzip, type Gzip } from "node:zlib";

import { diffLiveSnapshots } from "@spiritagent/api/live-update";
import type { DesktopConversationDelta, DesktopSnapshot } from "@spiritagent/api/types";

import { acceptsEncoding, withHttpSandboxUrl, writeJson } from "./http-io.js";
import { isJsonObject } from "./payload-decoders.js";
import { registerDesktopWebHostDeviceConnection } from "./web-host-state.js";

export interface SharedEventDeltaCache {
  prev?: DesktopSnapshot;
  next?: DesktopSnapshot;
  delta?: DesktopConversationDelta;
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
}): Promise<void> {
  if (!subscribeHostUpdates) {
    writeJson(request, response, 404, { error: "Host updates are unavailable." });
    return;
  }

  const connectionId = randomUUID();
  let closed = false;
  let unregisterConnection = () => {};
  let unsubscribe = () => {};
  let unsubscribeToolTabs = () => {};
  let unsubscribePageEvents = () => {};
  let reportedConnected = false;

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
    gzipStream = createGzip({ level: 6 });
    gzipStream.on("error", () => {
      forceCloseResponse();
    });
    gzipStream.pipe(response);
    gzipStream.write("\n");
    gzipStream.flush(zlibConstants.Z_SYNC_FLUSH);
  } else {
    response.write("\n");
  }

  const writeRawLine = (line: string) => {
    if (closed || response.destroyed || response.writableEnded) {
      return;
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

  unsubscribe = subscribeHostUpdates((snapshot) => {
    if (!isDesktopSnapshotLike(snapshot)) {
      writeStreamEvent(withHttpSandboxUrl(snapshot, sandboxUrl));
      return;
    }
    const nextSeq = (eventSeq += 1);
    if (lastSentSnapshot) {
      let delta: DesktopConversationDelta | undefined;
      if (sharedDeltaCache.prev === lastSentSnapshot && sharedDeltaCache.next === snapshot) {
        delta = sharedDeltaCache.delta;
      } else {
        delta = diffLiveSnapshots(lastSentSnapshot, snapshot);
        sharedDeltaCache.prev = lastSentSnapshot;
        sharedDeltaCache.next = snapshot;
        sharedDeltaCache.delta = delta;
      }
      lastSentSnapshot = snapshot;
      if (delta) {
        writeStreamEvent({ ...delta, seq: nextSeq });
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

  if (subscribeWorkspaceToolTabsUpdates) {
    unsubscribeToolTabs = subscribeWorkspaceToolTabsUpdates((windowId, snapshot) => {
      writeStreamEvent({ kind: "workspace-tool-tabs", windowId, snapshot });
    });
  }
  if (subscribeExtensionPageEvents) {
    unsubscribePageEvents = subscribeExtensionPageEvents((event) => {
      writeStreamEvent({ kind: "extension-page-event", event });
    });
  }

  await new Promise<void>((resolve) => {
    const finish = () => {
      closeStream();
      resolve();
    };
    if (closed || response.destroyed || response.writableEnded) {
      finish();
      return;
    }
    response.once("close", finish);
    request.once("aborted", finish);
  });
}
