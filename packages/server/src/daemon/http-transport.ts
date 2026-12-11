import { createServer, type Server as HttpServer } from "node:http";
import type { Socket } from "node:net";

import { readCurrentToken, tokenEquals } from "../auth-token.js";
import { notification, PROTOCOL_VERSION, SERVER_CONNECTED } from "../protocol/index.js";
import {
  acceptUpgrade,
  isWebSocketUpgrade,
  rejectUpgrade,
  type WebSocketConnection,
} from "../ws/websocket-server.js";
import type { DaemonConnectionRegistry } from "./connection-registry.js";
import { extractPresentedToken } from "./rpc-dispatcher.js";

export interface DaemonHttpTransportOptions {
  host: string;
  requestedPort: number;
  dataDir: string;
  instanceId: string;
  version: string;
  registry: DaemonConnectionRegistry;
  onClientConnected: () => void;
  onClientGone: (conn: WebSocketConnection) => void;
  onMessage: (conn: WebSocketConnection, data: string | Buffer) => Promise<void>;
}

export interface BoundDaemonHttpServer {
  readonly httpServer: HttpServer;
  readonly port: number;
}

export async function startDaemonHttpServer(
  options: DaemonHttpTransportOptions,
): Promise<BoundDaemonHttpServer> {
  const {
    host,
    requestedPort,
    dataDir,
    instanceId,
    version,
    registry,
    onClientConnected,
    onClientGone,
    onMessage,
  } = options;

  const httpServer: HttpServer = createServer((_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  httpServer.on("upgrade", (req, rawSocket, head) => {
    void head;
    // WS upgrades always ride on a net.Socket (or TLSSocket); @types/node
    // widens the event signature to Duplex.
    const socket = rawSocket as Socket;
    if (!isWebSocketUpgrade(req)) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    void (async () => {
      const expected = await readCurrentToken(dataDir);
      const presented = extractPresentedToken(req.headers["authorization"], req.url);
      if (!expected || !tokenEquals(presented, expected)) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const conn = acceptUpgrade(req, socket);
      if (!conn) {
        return;
      }
      onClientConnected();
      registry.addConnection(conn);
      conn.send(
        JSON.stringify(
          notification(SERVER_CONNECTED, {
            protocolVersion: PROTOCOL_VERSION,
            instanceId,
            version,
          }),
        ),
      );
      conn.on("message", (data: string | Buffer) => {
        void onMessage(conn, data);
      });
      conn.on("close", () => {
        registry.deleteConnection(conn);
        onClientGone(conn);
      });
      conn.on("error", () => {
        registry.deleteConnection(conn);
        onClientGone(conn);
      });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => resolve());
  });

  const address = httpServer.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("failed to resolve listening address");
  }
  return { httpServer, port: address.port };
}
