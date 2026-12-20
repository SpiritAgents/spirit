import path from "node:path";
import { describe, expect, it } from "vitest";

import { buildAllowlistedWorkerEnv } from "./runner.js";
import {
  buildEvalSandboxProfileContent,
  escapeSeatbeltString,
  verifySandboxPreflight,
} from "./sandbox.js";

describe("sandbox", () => {
  it("escapes quotes and backslashes for Seatbelt profiles", () => {
    expect(escapeSeatbeltString('/tmp/a"b\\c')).toBe('/tmp/a\\"b\\\\c');
  });

  it("generates a Seatbelt profile that denies home/repo/sibling reads, subtree metadata stat, hard links, and network while permitting workspace writes", () => {
    const profile = buildEvalSandboxProfileContent({
      realWorkspace: "/Users/tester/repo/tmp/ev-1/r1/w",
      realEvalRoot: "/Users/tester/repo/tmp/ev-1",
      realRepoRoot: "/Users/tester/repo",
      realDataDir: "/Users/tester/repo/tmp/ev-1/r1/d",
      homeDir: "/Users/tester",
      nodePrefix: "/usr/local",
    });

    expect(profile).toContain("(deny network*)");
    expect(profile).toContain('(deny file-read* (subpath "/Users/tester"))');
    expect(profile).toContain('(deny file-read* (subpath "/Users/tester/repo"))');
    expect(profile).toContain('(deny file-read* (subpath "/Users/tester/repo/tmp/ev-1"))');
    expect(profile).toContain('(allow file-read* (subpath "/Users/tester/repo/tmp/ev-1/r1/w"))');
    expect(profile).toContain(
      '(allow file-read* (subpath "/Users/tester/repo/tmp/ev-1/r1/d/sessions"))',
    );
    expect(profile).not.toContain("(allow file-read-metadata (subpath");
    expect(profile).toContain('(allow file-read-metadata (literal "/Users/tester"))');
    expect(profile).toContain('(allow file-read-metadata (literal "/Users/tester/repo"))');
    expect(profile).toContain("(deny file-link)");
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain('(allow file-write* (subpath "/Users/tester/repo/tmp/ev-1/r1/w"))');
  });

  it("passes only allowlisted base vars and the selected API key env var to workers", () => {
    const env = buildAllowlistedWorkerEnv(
      {
        PATH: "/usr/bin",
        HOME: "/Users/tester",
        AWS_SECRET_ACCESS_KEY: "should-not-leak",
        GITHUB_TOKEN: "should-not-leak",
        OTHER_PROVIDER_KEY: "should-not-leak",
        SELECTED_API_KEY: "allowed-for-worker",
      },
      "SELECTED_API_KEY",
    );

    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/Users/tester");
    expect(env.SELECTED_API_KEY).toBe("allowed-for-worker");
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.OTHER_PROVIDER_KEY).toBeUndefined();
  });

  it.skipIf(process.platform !== "darwin")(
    "runs concurrent macOS sandbox-exec preflight checks and preserves check order",
    async () => {
      const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
      const result = await verifySandboxPreflight(repoRoot);
      expect(result).toEqual({
        ok: true,
        checks: [
          "own_workspace_read",
          "own_workspace_write",
          "node_exec",
          "git_exec",
          "sibling_read_blocked",
          "repo_read_blocked",
          "metadata_stat_blocked",
          "hardlink_blocked",
          "loopback_network_blocked",
        ],
      });
    },
  );
});
