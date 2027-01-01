import { randomUUID } from "node:crypto";

import type { ExtensionHostClientChannel } from "../extension-host-bridge.js";
import { notification, type ClientKind } from "../protocol/index.js";
import { encodeTextFrame, type WebSocketConnection } from "../ws/websocket-server.js";

export interface ClientState {
  clientKind?: ClientKind;
  clientId?: string;
  extensionHostClientId?: string;
  extensionHostChannel?: ExtensionHostClientChannel;
  workspaceRoot?: string;
  attachedSessionIds?: Set<string>;
}

export class DaemonConnectionRegistry {
  private readonly connections = new Set<WebSocketConnection>();
  private readonly clientStates = new Map<WebSocketConnection, ClientState>();
  private readonly sessionSubscribers = new Map<string, Set<WebSocketConnection>>();

  get size(): number {
    return this.connections.size;
  }

  addConnection(conn: WebSocketConnection): void {
    this.connections.add(conn);
  }

  deleteConnection(conn: WebSocketConnection): void {
    this.connections.delete(conn);
  }

  getClientState(conn: WebSocketConnection): ClientState | undefined {
    return this.clientStates.get(conn);
  }

  getOrCreateClientState(conn: WebSocketConnection): ClientState {
    let state = this.clientStates.get(conn);
    if (!state) {
      state = {};
      this.clientStates.set(conn, state);
    }
    return state;
  }

  setClientState(conn: WebSocketConnection, state: ClientState): void {
    this.clientStates.set(conn, state);
  }

  deleteClientState(conn: WebSocketConnection): void {
    this.clientStates.delete(conn);
  }

  resolveClientId(state: ClientState | undefined): string {
    if (state?.clientId?.trim()) {
      return state.clientId.trim();
    }
    const generated = `client_${randomUUID().replaceAll("-", "")}`;
    if (state) {
      state.clientId = generated;
    }
    return generated;
  }

  trackAttachment(conn: WebSocketConnection, sessionId: string): void {
    const state = this.getOrCreateClientState(conn);
    if (!state.attachedSessionIds) {
      state.attachedSessionIds = new Set();
    }
    state.attachedSessionIds.add(sessionId);
    let subscribers = this.sessionSubscribers.get(sessionId);
    if (!subscribers) {
      subscribers = new Set();
      this.sessionSubscribers.set(sessionId, subscribers);
    }
    subscribers.add(conn);
  }

  untrackAttachment(conn: WebSocketConnection, sessionId: string): void {
    this.clientStates.get(conn)?.attachedSessionIds?.delete(sessionId);
    const subscribers = this.sessionSubscribers.get(sessionId);
    if (subscribers) {
      subscribers.delete(conn);
      if (subscribers.size === 0) {
        this.sessionSubscribers.delete(sessionId);
      }
    }
  }

  untrackSessionForAll(sessionId: string): void {
    for (const conn of this.connections.values()) {
      this.untrackAttachment(conn, sessionId);
    }
  }

  requireAttachedToSession(clientState: ClientState | undefined, sessionId: string): void {
    if (!clientState?.attachedSessionIds?.has(sessionId)) {
      throw new Error("client is not attached to session");
    }
  }

  broadcastAll(method: string, params: unknown): void {
    if (this.connections.size === 0) {
      return;
    }
    const frame = encodeTextFrame(JSON.stringify(notification(method, params)));
    for (const conn of this.connections) {
      conn.sendEncodedFrame(frame);
    }
  }

  hasSessionSubscribers(sessionId: string): boolean {
    return this.sessionSubscribers.has(sessionId);
  }

  broadcastToSession(sessionId: string, method: string, params: unknown): number {
    const subscribers = this.sessionSubscribers.get(sessionId);
    if (!subscribers || subscribers.size === 0) {
      return 0;
    }
    const frame = encodeTextFrame(JSON.stringify(notification(method, params)));
    for (const conn of subscribers) {
      conn.sendEncodedFrame(frame);
    }
    return subscribers.size;
  }

  closeAll(code: number, reason: string): void {
    for (const conn of this.connections) {
      conn.close(code, reason);
    }
    this.connections.clear();
    this.clientStates.clear();
    this.sessionSubscribers.clear();
  }
}
