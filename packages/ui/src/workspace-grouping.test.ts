import { describe, expect, it } from "vitest";

import {
  isSpiritWorktreeWorkspaceRoot,
  resolveSessionWorkLocation,
  resolveWorkspaceGroupingRoot,
} from "./workspace-grouping.js";

describe("workspace-grouping", () => {
  it("groups POSIX Spirit worktree paths under their parent repository root", () => {
    expect(resolveWorkspaceGroupingRoot("/Users/dev/project.worktrees/feature-a")).toBe(
      "/Users/dev/project",
    );
    expect(resolveWorkspaceGroupingRoot("/Users/dev/project.worktrees/feature-a/")).toBe(
      "/Users/dev/project",
    );
    expect(isSpiritWorktreeWorkspaceRoot("/Users/dev/project.worktrees/feature-a")).toBe(true);
    expect(resolveSessionWorkLocation("/Users/dev/project.worktrees/feature-a")).toBe("worktree");
  });

  it("groups Windows Spirit worktree paths with backslashes and trailing separators", () => {
    expect(resolveWorkspaceGroupingRoot("C:\\Users\\dev\\repo.worktrees\\fix-123\\")).toBe(
      "C:/Users/dev/repo",
    );
    expect(isSpiritWorktreeWorkspaceRoot("C:\\Users\\dev\\repo.worktrees\\fix-123")).toBe(true);
    expect(resolveSessionWorkLocation("C:\\Users\\dev\\repo.worktrees\\fix-123")).toBe("worktree");
  });

  it("keeps standard local workspace paths normalized without stripping non-worktree segments", () => {
    expect(resolveWorkspaceGroupingRoot("  /Users/dev/project/  ")).toBe("/Users/dev/project");
    expect(resolveWorkspaceGroupingRoot("D:\\work\\app\\")).toBe("D:/work/app");
    expect(isSpiritWorktreeWorkspaceRoot("/Users/dev/project")).toBe(false);
    expect(resolveSessionWorkLocation("/Users/dev/project")).toBe("local");
  });

  it("does not misclassify nested subdirectories inside a worktree or bare .worktrees suffix", () => {
    expect(isSpiritWorktreeWorkspaceRoot("/Users/dev/project.worktrees")).toBe(false);
    expect(isSpiritWorktreeWorkspaceRoot("/Users/dev/project.worktrees/a/sub")).toBe(false);
    expect(resolveWorkspaceGroupingRoot("/Users/dev/project.worktrees/a/sub")).toBe(
      "/Users/dev/project.worktrees/a/sub",
    );
    expect(resolveSessionWorkLocation("/Users/dev/project.worktrees")).toBe("local");
  });

  it("handles empty and whitespace-only paths safely", () => {
    expect(resolveWorkspaceGroupingRoot("")).toBe("");
    expect(resolveWorkspaceGroupingRoot("   ")).toBe("");
    expect(isSpiritWorktreeWorkspaceRoot("   ")).toBe(false);
    expect(resolveSessionWorkLocation("")).toBe("local");
  });
});
