import assert from "node:assert/strict";
import path from "node:path";
import { describe, test, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: true },
  BrowserWindow: { getAllWindows: () => [] },
}));

import { resolvePreview } from "../../electron/preview.ts";

describe("resolvePreview", () => {
  const root = "/tmp/previews/0123456789abcdef";
  const primary = "/repo/primary";
  const worktree = "/repo/worktrees/feature";
  const source = "/home/user/.spirit";

  function baseEnv(overrides = {}) {
    return {
      SPIRIT_PREVIEW_NAME: "Spirit Feature 01234",
      SPIRIT_PREVIEW_WORKSPACE_ROOT: worktree,
      SPIRIT_PREVIEW_PRIMARY: primary,
      SPIRIT_PREVIEW_SOURCE: source,
      SPIRIT_PREVIEW_RESUME: '{"threads":[],"text":""}',
      ...overrides,
    };
  }

  test("isolates a linked worktree when SPIRIT_PREVIEW_DAILY is unset or 0", () => {
    const env = baseEnv({ SPIRIT_PREVIEW_DAILY: "0" });
    const resolved = resolvePreview(
      ["electron", "main.js", `--spirit-preview=${root}`],
      env,
      false,
    );
    assert.deepEqual(resolved, {
      name: "Spirit Feature 01234",
      root,
      local: false,
      resume: { threads: [], text: "" },
    });
    assert.equal(env.SPIRIT_DATA_DIR, path.join(root, "data"));
    assert.equal(env.SPIRIT_SERVER_DATA_DIR, path.join(root, "data"));
    assert.equal(env.SPIRIT_WORKSPACE_ROOT, worktree);
    assert.equal(env.SPIRIT_PREVIEW_ID, "0123456789abcdef");
  });

  test("uses daily data and strips preview env vars when SPIRIT_PREVIEW_DAILY=1 on a linked worktree", () => {
    const env = baseEnv({ SPIRIT_PREVIEW_DAILY: "1" });
    const resolved = resolvePreview(
      ["electron", "main.js", `--spirit-preview=${root}`],
      env,
      false,
    );
    assert.deepEqual(resolved, {
      name: "Spirit Feature 01234",
      root,
      local: true,
      resume: { threads: [], text: "" },
    });
    assert.equal(env.SPIRIT_DATA_DIR, source);
    assert.equal(env.SPIRIT_PREVIEW_ID, undefined);
    assert.equal(env.SPIRIT_PREVIEW_DAILY, undefined);
    assert.equal(env.SPIRIT_PREVIEW_NAME, undefined);
  });
});
