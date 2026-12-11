import {
  optionalBoolean,
  optionalEnum,
  optionalFiniteNumber,
  optionalString,
  requireFiniteNumber,
  requireNonEmptyString,
} from "./params.js";
import type { HostRpcHandlerMap } from "./types.js";

const PAIRING_OUTPUTS = ["svg", "terminal"] as const;

export const remoteControlHandlers: HostRpcHandlerMap = {
  "remote.getState": (_params, ctx) => ctx.remoteControl.getState(),

  "remote.enable": (_params, ctx) => ctx.remoteControl.enable(),

  "remote.disable": (_params, ctx) => ctx.remoteControl.disable(),

  "remote.configure": (params, ctx) => {
    const host = optionalString(params, "host");
    const port = optionalFiniteNumber(params, "port");
    return ctx.remoteControl.configure({
      ...(host !== undefined ? { host } : {}),
      ...(port !== undefined ? { port } : {}),
    });
  },

  "remote.pair": (params, ctx) => {
    const ownerClientId = requireNonEmptyString(params, "ownerClientId");
    const origin = requireNonEmptyString(params, "origin");
    const name = optionalString(params, "name");
    const output = optionalEnum(params, "output", PAIRING_OUTPUTS);
    return ctx.remoteControl.pair({
      ownerClientId,
      origin,
      ...(name !== undefined ? { name } : {}),
      ...(output !== undefined ? { output } : {}),
    });
  },

  "remote.approvePairing": (params, ctx) =>
    ctx.remoteControl.approvePairing(
      requireNonEmptyString(params, "pairingId"),
      requireNonEmptyString(params, "ownerClientId"),
    ),

  "remote.rejectPairing": (params, ctx) =>
    ctx.remoteControl.rejectPairing(
      requireNonEmptyString(params, "pairingId"),
      requireNonEmptyString(params, "ownerClientId"),
      optionalEnum(params, "output", PAIRING_OUTPUTS),
    ),

  "remote.cancelPairing": async (params, ctx) => {
    await ctx.remoteControl.cancelPairing(
      requireNonEmptyString(params, "pairingId"),
      requireNonEmptyString(params, "ownerClientId"),
    );
    return { ok: true };
  },

  "remote.renameDevice": (params, ctx) =>
    ctx.remoteControl.renameDevice(
      requireNonEmptyString(params, "deviceId"),
      requireNonEmptyString(params, "name"),
    ),

  "remote.revokeDevice": (params, ctx) =>
    ctx.remoteControl.revokeDevice(requireNonEmptyString(params, "deviceId")),

  "remote.requestAccess": (params, ctx) => {
    const token = requireNonEmptyString(params, "token");
    const userAgent = optionalString(params, "userAgent");
    const ip = optionalString(params, "ip");
    const recordConnection = optionalBoolean(params, "recordConnection") === true;
    return ctx.remoteControl.requestAccess(token, {
      ...(userAgent !== undefined ? { userAgent } : {}),
      ...(ip !== undefined ? { ip } : {}),
      recordConnection,
    });
  },

  "remote.registerHost": async (params, ctx) => {
    await ctx.remoteControl.registerHost(
      requireNonEmptyString(params, "instanceId"),
      requireFiniteNumber(params, "pid"),
      requireNonEmptyString(params, "host"),
      requireFiniteNumber(params, "port"),
    );
    return { ok: true };
  },

  "remote.unregisterHost": async (params, ctx) => {
    await ctx.remoteControl.unregisterHost(requireNonEmptyString(params, "instanceId"));
    return { ok: true };
  },

  "remote.reportConnection": (params, ctx) =>
    ctx.remoteControl.reportDeviceConnection({
      instanceId: requireNonEmptyString(params, "instanceId"),
      deviceId: requireNonEmptyString(params, "deviceId"),
      connectionId: requireNonEmptyString(params, "connectionId"),
      connected: optionalBoolean(params, "connected") === true,
    }),
};
