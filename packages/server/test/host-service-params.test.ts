import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";

import { HostService } from "../src/host-service.js";
import {
  AGENT_MODES,
  decodeAgentMode,
  decodeBooleanRecord,
  decodeExtensionPageContext,
  decodeParamsObject,
  optionalFiniteNumber,
  optionalNonEmptyString,
  optionalStringArray,
  requireBoolean,
  requireEnum,
  requireFiniteNumber,
  requireNonEmptyString,
  requireRecord,
} from "../src/host-service/params.js";
import { JSON_RPC_INVALID_PARAMS, JsonRpcInvalidParamsError } from "../src/protocol/json-rpc.js";
import type { SessionManager } from "../src/session-manager.js";

function assertInvalidParams(fn: () => unknown, pattern?: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof JsonRpcInvalidParamsError);
    assert.equal(err.code, JSON_RPC_INVALID_PARAMS);
    if (pattern) {
      assert.match(err.message, pattern);
    }
    return true;
  });
}

describe("host-service typed param decoders", () => {
  it("decodes params objects and rejects non-object values", () => {
    assert.deepEqual(decodeParamsObject(undefined), {});
    assert.deepEqual(decodeParamsObject(null), {});
    assert.deepEqual(decodeParamsObject({ ok: true }), { ok: true });
    assertInvalidParams(() => decodeParamsObject(["bad"]));
    assertInvalidParams(() => decodeParamsObject("bad"));
    assertInvalidParams(() => decodeParamsObject(42));
  });

  it("validates AgentMode strictly against agent | plan | ask | debug", () => {
    for (const mode of AGENT_MODES) {
      assert.equal(decodeAgentMode({ agentMode: mode }), mode);
    }
    assert.equal(decodeAgentMode({}), "agent");
    assert.equal(decodeAgentMode({ agentMode: undefined }), "agent");
    assert.equal(decodeAgentMode({ agentMode: null }), "agent");

    assertInvalidParams(() => decodeAgentMode({ agentMode: "unknown-mode" }), /invalid agentMode/);
    assertInvalidParams(() => decodeAgentMode({ agentMode: "PLAN" }), /invalid agentMode/);
    assertInvalidParams(() => decodeAgentMode({ agentMode: "" }), /invalid agentMode/);
    assertInvalidParams(() => decodeAgentMode({ agentMode: 123 }), /invalid agentMode/);
  });

  it("validates required and optional primitive/collection decoders", () => {
    assert.equal(requireNonEmptyString({ name: "  alpha  " }, "name"), "alpha");
    assertInvalidParams(() => requireNonEmptyString({ name: "   " }, "name"), /missing name/);
    assertInvalidParams(() => requireNonEmptyString({ name: 5 }, "name"), /missing name/);

    assert.equal(optionalNonEmptyString({}, "ref"), undefined);
    assert.equal(optionalNonEmptyString({ ref: "  " }, "ref"), undefined);
    assert.equal(optionalNonEmptyString({ ref: " main " }, "ref"), "main");
    assertInvalidParams(() => optionalNonEmptyString({ ref: 42 }, "ref"), /invalid ref/);

    assert.equal(requireFiniteNumber({ port: 8080 }, "port"), 8080);
    assertInvalidParams(() => requireFiniteNumber({ port: Number.NaN }, "port"));
    assertInvalidParams(() => requireFiniteNumber({ port: "8080" }, "port"));

    assert.equal(optionalFiniteNumber({}, "timeoutMs"), undefined);
    assert.equal(optionalFiniteNumber({ timeoutMs: 5000 }, "timeoutMs"), 5000);
    assertInvalidParams(() =>
      optionalFiniteNumber({ timeoutMs: Number.POSITIVE_INFINITY }, "timeoutMs"),
    );

    assert.equal(requireBoolean({ enabled: false }, "enabled"), false);
    assertInvalidParams(() => requireBoolean({ enabled: "true" }, "enabled"));

    assert.deepEqual(requireRecord({ values: { a: 1 } }, "values"), { a: 1 });
    assertInvalidParams(() => requireRecord({ values: [] }, "values"));
    assertInvalidParams(() => requireRecord({}, "values"));

    assert.equal(requireEnum({ kind: "tab" }, "kind", ["view", "tab", "icon"] as const), "tab");
    assertInvalidParams(() =>
      requireEnum({ kind: "other" }, "kind", ["view", "tab", "icon"] as const),
    );

    assert.deepEqual(optionalStringArray({ ids: ["a", "b"] }, "ids"), ["a", "b"]);
    assert.equal(optionalStringArray({}, "ids"), undefined);
    assertInvalidParams(() => optionalStringArray({ ids: "a" }, "ids"));
    assertInvalidParams(() => optionalStringArray({ ids: ["a", 2] }, "ids"));

    assert.deepEqual(
      decodeBooleanRecord({ overrides: { ruleA: true, ruleB: false } }, "overrides"),
      {
        ruleA: true,
        ruleB: false,
      },
    );
    assertInvalidParams(() => decodeBooleanRecord({ overrides: { ruleA: "yes" } }, "overrides"));

    assert.deepEqual(decodeExtensionPageContext(undefined), {
      workspaceRoot: "",
      sessionKey: "",
      branch: "",
    });
    assert.deepEqual(
      decodeExtensionPageContext({ workspaceRoot: "/repo", sessionKey: "s1", branch: "main" }),
      { workspaceRoot: "/repo", sessionKey: "s1", branch: "main" },
    );
    assertInvalidParams(() => decodeExtensionPageContext("not-an-object"));
  });

  it("rejects invalid agentMode and malformed params through HostService.handle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-host-params-"));
    try {
      const service = new HostService(dir, undefined as unknown as SessionManager);

      await assert.rejects(
        service.handle("host.loadPlanMetadata", {
          workspaceRoot: dir,
          agentMode: "invalid-mode",
        }),
        (err: unknown) =>
          err instanceof JsonRpcInvalidParamsError &&
          err.code === JSON_RPC_INVALID_PARAMS &&
          /invalid agentMode/.test(err.message),
      );

      await assert.rejects(
        service.handle("host.loadCliMetadata", {
          workspaceRoot: dir,
          agentMode: "not-a-mode",
        }),
        (err: unknown) =>
          err instanceof JsonRpcInvalidParamsError && err.code === JSON_RPC_INVALID_PARAMS,
      );

      await assert.rejects(
        service.handle("host.checkPermission", "not-an-object"),
        (err: unknown) =>
          err instanceof JsonRpcInvalidParamsError && err.code === JSON_RPC_INVALID_PARAMS,
      );

      await assert.rejects(
        service.handle("host.setExtensionEnabled", { id: "ext-1", enabled: "yes" }),
        (err: unknown) =>
          err instanceof JsonRpcInvalidParamsError && err.code === JSON_RPC_INVALID_PARAMS,
      );

      const validPlan = (await service.handle("host.loadPlanMetadata", {
        workspaceRoot: dir,
        agentMode: "plan",
      })) as { agentMode: string };
      assert.equal(validPlan.agentMode, "plan");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
