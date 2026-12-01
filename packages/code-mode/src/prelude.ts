import type { CodeModeToolDescriptor } from "./types.js";

export interface PreludeToolRegistration {
  canonicalName: string;
  jsPath: string;
  namespace?: string;
  toolIdent: string;
  rawAlias?: string;
}

export function buildPreludeToolRegistrations(
  tools: readonly CodeModeToolDescriptor[],
): PreludeToolRegistration[] {
  const registrations: PreludeToolRegistration[] = [];
  for (const tool of tools) {
    // Prevent recursive execute calls inside the sandbox.
    if (tool.canonicalName === "execute" || tool.jsPath === "execute") {
      continue;
    }
    const dotIndex = tool.jsPath.indexOf(".");
    if (dotIndex > 0) {
      const namespace = tool.jsPath.slice(0, dotIndex);
      const toolIdent = tool.jsPath.slice(dotIndex + 1);
      registrations.push({
        canonicalName: tool.canonicalName,
        jsPath: tool.jsPath,
        namespace,
        toolIdent,
        ...(tool.rawAlias && tool.rawAlias !== toolIdent ? { rawAlias: tool.rawAlias } : {}),
      });
    } else {
      registrations.push({
        canonicalName: tool.canonicalName,
        jsPath: tool.jsPath,
        toolIdent: tool.jsPath,
        ...(tool.rawAlias && tool.rawAlias !== tool.jsPath ? { rawAlias: tool.rawAlias } : {}),
      });
    }
  }
  return registrations;
}

/**
 * Generates the sandbox prelude evaluated inside QuickJS before guest code runs.
 * Captures internal host bridge functions inside a closure and deletes them from globalThis
 * so guest code can never invoke or tamper with raw bridge primitives.
 */
export function buildSandboxPreludeScript(
  registrations: readonly PreludeToolRegistration[],
): string {
  const serializedRegistrations = JSON.stringify(registrations);
  return `
"use strict";
(() => {
  const hostInvoke = globalThis.__spiritHostInvoke;
  const hostDescribe = globalThis.__spiritHostDescribe;
  const hostLog = globalThis.__spiritHostLog;
  delete globalThis.__spiritHostInvoke;
  delete globalThis.__spiritHostDescribe;
  delete globalThis.__spiritHostLog;

  // quickjs-wasi/url.so exposes URL and URLSearchParams but omits the URL.prototype.searchParams
  // getter; bridge it cleanly so standard url.searchParams.get(...) works as expected.
  if (
    typeof URL === "function" &&
    typeof URLSearchParams === "function" &&
    !("searchParams" in URL.prototype)
  ) {
    Object.defineProperty(URL.prototype, "searchParams", {
      enumerable: true,
      configurable: true,
      get() {
        const self = this;
        const params = new URLSearchParams(self.search);
        for (const method of ["append", "delete", "set", "sort"]) {
          const orig = params[method];
          if (typeof orig === "function") {
            params[method] = function (...args) {
              const res = orig.apply(params, args);
              const next = params.toString();
              self.search = next ? "?" + next : "";
              return res;
            };
          }
        }
        return params;
      },
    });
  }

  const MAX_DEPTH = 32;

  function formatValue(value, depth, seen) {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    const t = typeof value;
    if (t === "string") return depth === 0 ? value : JSON.stringify(value);
    if (t === "number" || t === "boolean") return String(value);
    if (t === "bigint") return value.toString() + "n";
    if (t === "symbol") return value.toString();
    if (t === "function") return "[Function " + (value.name || "anonymous") + "]";
    if (value instanceof Error) {
      return value.stack ? String(value.stack) : (value.name + ": " + value.message);
    }
    if (depth >= 4) return "[Object]";
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const items = value.slice(0, 50).map((item) => formatValue(item, depth + 1, seen));
        if (value.length > 50) items.push("... " + (value.length - 50) + " more");
        return "[" + items.join(", ") + "]";
      }
      if (value instanceof Map) {
        const entries = [];
        let count = 0;
        for (const [k, v] of value.entries()) {
          if (count++ >= 50) { entries.push("..."); break; }
          entries.push(formatValue(k, depth + 1, seen) + " => " + formatValue(v, depth + 1, seen));
        }
        return "Map(" + value.size + ") { " + entries.join(", ") + " }";
      }
      if (value instanceof Set) {
        const entries = [];
        let count = 0;
        for (const v of value.values()) {
          if (count++ >= 50) { entries.push("..."); break; }
          entries.push(formatValue(v, depth + 1, seen));
        }
        return "Set(" + value.size + ") { " + entries.join(", ") + " }";
      }
      const keys = Object.keys(value);
      const pairs = keys.slice(0, 50).map((k) => k + ": " + formatValue(value[k], depth + 1, seen));
      if (keys.length > 50) pairs.push("... " + (keys.length - 50) + " more");
      return "{ " + pairs.join(", ") + " }";
    } finally {
      seen.delete(value);
    }
  }

  function emitLog(level, args) {
    const parts = [];
    for (let i = 0; i < args.length; i++) {
      parts.push(formatValue(args[i], 0, new Set()));
    }
    hostLog(level, parts.join(" "));
  }

  Object.defineProperty(globalThis, "console", {
    value: Object.freeze({
      log: (...args) => emitLog("log", args),
      info: (...args) => emitLog("info", args),
      warn: (...args) => emitLog("warn", args),
      error: (...args) => emitLog("error", args),
    }),
    writable: false,
    enumerable: true,
    configurable: false,
  });

  function checkDepth(value, depth, seen) {
    if (depth > MAX_DEPTH) {
      throw new RangeError("Tool argument nesting exceeds maximum depth of " + MAX_DEPTH);
    }
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) {
      throw new TypeError("Tool arguments cannot contain circular references");
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          checkDepth(value[i], depth + 1, seen);
        }
      } else {
        const keys = Object.keys(value);
        for (let i = 0; i < keys.length; i++) {
          checkDepth(value[keys[i]], depth + 1, seen);
        }
      }
    } finally {
      seen.delete(value);
    }
  }

  function makeToolFunction(canonicalName, jsPath) {
    const fn = function (args) {
      const normalizedArgs = args === undefined ? {} : args;
      checkDepth(normalizedArgs, 0, new Set());
      const argsJson = JSON.stringify(normalizedArgs);
      return hostInvoke(canonicalName, jsPath, argsJson).then((resultJson) => {
        if (resultJson === undefined || resultJson === "") {
          return undefined;
        }
        return JSON.parse(resultJson);
      });
    };
    Object.defineProperty(fn, "name", { value: jsPath });
    return Object.freeze(fn);
  }

  const registrations = ${serializedRegistrations};
  const rootTools = Object.create(null);
  const namespaces = Object.create(null);
  const fnByIndex = new Array(registrations.length);

  for (let i = 0; i < registrations.length; i++) {
    const reg = registrations[i];
    const fn = makeToolFunction(reg.canonicalName, reg.jsPath);
    fnByIndex[i] = fn;
    if (reg.namespace) {
      let nsObj = namespaces[reg.namespace];
      if (!nsObj) {
        nsObj = Object.create(null);
        namespaces[reg.namespace] = nsObj;
      }
      nsObj[reg.toolIdent] = fn;
    } else {
      rootTools[reg.toolIdent] = fn;
    }
  }

  for (let i = 0; i < registrations.length; i++) {
    const reg = registrations[i];
    if (!reg.rawAlias) continue;
    const fn = fnByIndex[i];
    if (reg.namespace) {
      const nsObj = namespaces[reg.namespace];
      if (nsObj && !(reg.rawAlias in nsObj)) {
        nsObj[reg.rawAlias] = fn;
      }
    } else if (!(reg.rawAlias in rootTools) && !(reg.rawAlias in namespaces)) {
      rootTools[reg.rawAlias] = fn;
    }
  }

  for (const nsKey of Object.keys(namespaces)) {
    rootTools[nsKey] = Object.freeze(namespaces[nsKey]);
  }

  Object.defineProperty(globalThis, "tools", {
    value: Object.freeze(rootTools),
    writable: false,
    enumerable: true,
    configurable: false,
  });

  function describe(target) {
    if (typeof target !== "string" && !Array.isArray(target)) {
      throw new TypeError("describe() expects a tool name, namespace, or array of tool names.");
    }
    return hostDescribe(JSON.stringify(target));
  }

  Object.defineProperty(globalThis, "describe", {
    value: Object.freeze(describe),
    writable: false,
    enumerable: true,
    configurable: false,
  });
})();
`;
}
