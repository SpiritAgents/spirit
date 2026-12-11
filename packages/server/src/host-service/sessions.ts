import { executeStoredSessionCommand } from "../stored-session-service.js";
import type { HostRpcHandlerMap } from "./types.js";

const STORED_SESSION_METHODS = [
  "session.listStored",
  "session.loadStored",
  "session.exportStored",
  "session.updateStored",
  "session.deleteStored",
  "session.discardDraft",
  "session.importStored",
  "session.rewind",
  "session.fork",
] as const;

export const storedSessionHandlers: HostRpcHandlerMap = Object.fromEntries(
  STORED_SESSION_METHODS.map((method) => [
    method,
    (params, ctx) =>
      executeStoredSessionCommand(method, params, {
        spiritDataDir: ctx.spiritDataDir,
        sessions: ctx.sessions,
      }),
  ]),
);
