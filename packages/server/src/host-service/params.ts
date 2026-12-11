import type { AgentMode } from "@spiritagent/agent-core";
import type { HostExtensionPageContext } from "@spiritagent/extensions";

import { JsonRpcInvalidParamsError } from "../protocol/json-rpc.js";

export const AGENT_MODES = [
  "agent",
  "plan",
  "ask",
  "debug",
] as const satisfies readonly AgentMode[];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeParamsObject(rawParams: unknown): Record<string, unknown> {
  if (rawParams === undefined || rawParams === null) {
    return {};
  }
  if (!isPlainRecord(rawParams)) {
    throw new JsonRpcInvalidParamsError("params must be a JSON object");
  }
  return rawParams;
}

export function requireNonEmptyString(
  params: Record<string, unknown>,
  key: string,
  errorMessage?: string,
): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new JsonRpcInvalidParamsError(errorMessage ?? `missing ${key}`);
  }
  return value.trim();
}

export function requireRawNonEmptyString(
  params: Record<string, unknown>,
  key: string,
  errorMessage?: string,
): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new JsonRpcInvalidParamsError(errorMessage ?? `missing ${key}`);
  }
  return value;
}

export function optionalNonEmptyString(
  params: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected string`);
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected string`);
  }
  return value;
}

export function requireFiniteNumber(params: Record<string, unknown>, key: string): number {
  const value = params[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new JsonRpcInvalidParamsError(`missing ${key}`);
  }
  return value;
}

export function optionalFiniteNumber(
  params: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected finite number`);
  }
  return value;
}

export function requireBoolean(params: Record<string, unknown>, key: string): boolean {
  const value = params[key];
  if (typeof value !== "boolean") {
    throw new JsonRpcInvalidParamsError(`missing ${key}`);
  }
  return value;
}

export function optionalBoolean(params: Record<string, unknown>, key: string): boolean | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected boolean`);
  }
  return value;
}

export function requireRecord(
  params: Record<string, unknown>,
  key: string,
  errorMessage?: string,
): Record<string, unknown> {
  const value = params[key];
  if (!isPlainRecord(value)) {
    throw new JsonRpcInvalidParamsError(errorMessage ?? `missing ${key}`);
  }
  return value;
}

export function optionalRecord(
  params: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainRecord(value)) {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected object`);
  }
  return value;
}

export function optionalArray(params: Record<string, unknown>, key: string): unknown[] | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new JsonRpcInvalidParamsError(`invalid ${key}: expected array`);
  }
  return value;
}

export function optionalStringArray(
  params: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const arr = optionalArray(params, key);
  if (arr === undefined) {
    return undefined;
  }
  for (const entry of arr) {
    if (typeof entry !== "string") {
      throw new JsonRpcInvalidParamsError(`invalid ${key}: expected array of strings`);
    }
  }
  return arr as string[];
}

export function requireEnum<T extends string>(
  params: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  errorMessage?: string,
): T {
  const value = params[key];
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new JsonRpcInvalidParamsError(
      errorMessage ?? `invalid ${key} (expected ${allowed.map((v) => `"${v}"`).join(" | ")})`,
    );
  }
  return value as T;
}

export function optionalEnum<T extends string>(
  params: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  errorMessage?: string,
): T | undefined {
  const value = params[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  return requireEnum(params, key, allowed, errorMessage);
}

export function isAgentMode(value: unknown): value is AgentMode {
  return typeof value === "string" && (AGENT_MODES as readonly string[]).includes(value);
}

export function decodeAgentMode(
  params: Record<string, unknown>,
  key = "agentMode",
  defaultValue: AgentMode = "agent",
): AgentMode {
  const value = params[key];
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (!isAgentMode(value)) {
    throw new JsonRpcInvalidParamsError(
      `invalid ${key} (expected "agent" | "plan" | "ask" | "debug")`,
    );
  }
  return value;
}

export function requireWorkspaceRoot(params: Record<string, unknown>): string {
  return requireRawNonEmptyString(params, "workspaceRoot", "missing workspaceRoot");
}

export function optionalWorkspaceRoot(params: Record<string, unknown>): string | undefined {
  const value = params["workspaceRoot"];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new JsonRpcInvalidParamsError("invalid workspaceRoot: expected string");
  }
  return value.trim() ? value : undefined;
}

export function requireSessionId(params: Record<string, unknown>): string {
  return requireRawNonEmptyString(params, "sessionId", "missing sessionId");
}

export function optionalLocale(params: Record<string, unknown>): string | undefined {
  return optionalNonEmptyString(params, "locale");
}

export function decodeBooleanRecord(
  params: Record<string, unknown>,
  key: string,
): Record<string, boolean> {
  const record = optionalRecord(params, key) ?? {};
  const result: Record<string, boolean> = {};
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (typeof entryValue !== "boolean") {
      throw new JsonRpcInvalidParamsError(`invalid ${key}.${entryKey}: expected boolean`);
    }
    result[entryKey] = entryValue;
  }
  return result;
}

export function decodeExtensionPageContext(raw: unknown): HostExtensionPageContext {
  if (raw === undefined || raw === null) {
    return { workspaceRoot: "", sessionKey: "", branch: "" };
  }
  if (!isPlainRecord(raw)) {
    throw new JsonRpcInvalidParamsError("invalid context: expected object");
  }
  return {
    workspaceRoot: optionalString(raw, "workspaceRoot") ?? "",
    sessionKey: optionalString(raw, "sessionKey") ?? "",
    branch: optionalString(raw, "branch") ?? "",
  };
}
