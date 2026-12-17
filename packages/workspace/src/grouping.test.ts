import path from "node:path";

import { describe, expect, test } from "vitest";

import {
  isSpiritWorktreeWorkspaceRoot,
  normalizeWorkspacePathForMatch,
  resolveSessionWorkLocation,
  resolveWorkspaceGroupingRoot,
} from "./grouping.js";

describe("browser-safe workspace grouping", () => {
  test("maps POSIX and Windows worktree paths back to their primary repository root", () => {
    expect(resolveWorkspaceGroupingRoot("/Users/dev/spirit.worktrees/spirit-feat-1")).toBe(
      "/Users/dev/spirit",
    );
    expect(resolveWorkspaceGroupingRoot("/Users/dev/spirit.worktrees/spirit-feat-1/")).toBe(
      "/Users/dev/spirit",
    );
    expect(resolveWorkspaceGroupingRoot("D:\\Spirit.worktrees\\spirit-hello-test")).toBe(
      "D:/Spirit",
    );
    expect(resolveWorkspaceGroupingRoot("D:\\Spirit\\")).toBe("D:/Spirit");
    expect(resolveWorkspaceGroupingRoot("   ")).toBe("");
  });

  test("identifies worktree paths and session work locations", () => {
    expect(isSpiritWorktreeWorkspaceRoot("/repo.worktrees/spirit-alpha")).toBe(true);
    expect(isSpiritWorktreeWorkspaceRoot("C:\\repo.worktrees\\spirit-alpha\\")).toBe(true);
    expect(isSpiritWorktreeWorkspaceRoot("/repo")).toBe(false);
    expect(isSpiritWorktreeWorkspaceRoot("/repo.worktrees/a/nested")).toBe(false);

    expect(resolveSessionWorkLocation("/repo.worktrees/spirit-alpha")).toBe("worktree");
    expect(resolveSessionWorkLocation("/repo")).toBe("local");
    expect(normalizeWorkspacePathForMatch("  C:\\repo\\sub\\  ")).toBe("C:/repo/sub");
  });

  test("preserves POSIX and Windows drive roots", () => {
    expect(normalizeWorkspacePathForMatch("/")).toBe("/");
    expect(normalizeWorkspacePathForMatch("///")).toBe("/");
    expect(normalizeWorkspacePathForMatch("C:\\")).toBe("C:/");
    expect(normalizeWorkspacePathForMatch("C:/")).toBe("C:/");
    expect(normalizeWorkspacePathForMatch("C:\\\\")).toBe("C:/");

    expect(resolveWorkspaceGroupingRoot("/")).toBe("/");
    expect(resolveWorkspaceGroupingRoot("C:\\")).toBe("C:/");
    expect(resolveWorkspaceGroupingRoot("C:/")).toBe("C:/");
    expect(path.win32.resolve(resolveWorkspaceGroupingRoot("C:\\"))).toBe("C:\\");
  });
});
