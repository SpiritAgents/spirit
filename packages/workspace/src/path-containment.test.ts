import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  canonicalizePath,
  canonicalPathOrResolved,
  isInsideSpiritManagedUserArea,
  isRelativePathEscape,
  isWithinRoot,
  pathCompareKey,
  pathHasPrefix,
} from "./path-containment.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "spirit-path-containment-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("isRelativePathEscape", () => {
  test("detects parent escapes and absolute paths", () => {
    expect(isRelativePathEscape("..")).toBe(true);
    expect(isRelativePathEscape("../secret")).toBe(true);
    expect(isRelativePathEscape("..\\secret")).toBe(true);
    expect(isRelativePathEscape("/etc/passwd")).toBe(true);
    expect(isRelativePathEscape("C:\\Windows\\System32")).toBe(true);
    expect(isRelativePathEscape("D:/other/file.txt")).toBe(true);
  });

  test("allows empty, nested, and double-dot-prefixed filenames", () => {
    expect(isRelativePathEscape("")).toBe(false);
    expect(isRelativePathEscape("src/index.ts")).toBe(false);
    expect(isRelativePathEscape("..env")).toBe(false);
    expect(isRelativePathEscape("dir/..hidden")).toBe(false);
  });
});

describe("pathCompareKey and pathHasPrefix", () => {
  test("normalizes Windows extended prefixes and UNC paths", () => {
    expect(pathCompareKey("\\\\?\\C:\\Users\\dev\\repo\\", { caseInsensitive: true })).toBe(
      "c:/users/dev/repo",
    );
    expect(
      pathHasPrefix("\\\\?\\C:\\Users\\dev\\repo\\src\\app.ts", "C:\\Users\\dev\\repo", {
        caseInsensitive: true,
      }),
    ).toBe(true);
    expect(
      pathHasPrefix("\\\\?\\UNC\\server\\share\\sub\\file.txt", "\\\\server\\share", {
        caseInsensitive: true,
      }),
    ).toBe(true);
    expect(
      pathHasPrefix("\\\\?\\UNC\\server\\share2\\file.txt", "\\\\server\\share", {
        caseInsensitive: true,
      }),
    ).toBe(false);
    expect(pathCompareKey("\\\\?\\C:\\Users\\..\\..\\Windows", { caseInsensitive: true })).toBe(
      "c:/windows",
    );
    expect(
      pathHasPrefix("\\\\?\\D:\\x\\..\\..\\C:\\repo\\file.txt", "C:\\repo", {
        caseInsensitive: true,
      }),
    ).toBe(false);
    expect(
      pathHasPrefix("\\\\?\\UNC\\server\\share\\..\\..\\..\\C:\\repo\\file.txt", "C:\\repo", {
        caseInsensitive: true,
      }),
    ).toBe(false);
    expect(
      pathHasPrefix("//?/C:/Users/dev/repo/src/app.ts", "C:\\Users\\dev\\repo", {
        caseInsensitive: true,
      }),
    ).toBe(true);
    expect(
      pathHasPrefix("//?/UNC/server/share/sub/file.txt", "\\\\server\\share", {
        caseInsensitive: true,
      }),
    ).toBe(true);
  });

  test("enforces path segment boundaries and root prefixes", () => {
    expect(pathHasPrefix("/workspace/src/file.ts", "/workspace")).toBe(true);
    expect(pathHasPrefix("/workspace", "/workspace")).toBe(true);
    expect(pathHasPrefix("/workspace-other/file.ts", "/workspace")).toBe(false);
    expect(pathHasPrefix("/workspace/../outside", "/workspace")).toBe(false);
    expect(pathHasPrefix("/any/file", "/")).toBe(true);
    expect(pathHasPrefix("C:\\repo\\file.ts", "C:\\", { caseInsensitive: true })).toBe(true);
    expect(pathHasPrefix("D:\\repo\\file.ts", "C:\\", { caseInsensitive: true })).toBe(false);
  });
});

describe("canonicalizePath and isWithinRoot", () => {
  test("resolves symlinks consistently for existing files and dangling targets", () => {
    const base = createTempDir();
    const realRoot = path.join(base, "real-root");
    const outsideDir = path.join(base, "outside");
    mkdirSync(realRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const linkedRoot = path.join(base, "linked-root");
    symlinkSync(realRoot, linkedRoot);

    const insideFile = path.join(realRoot, "inside.txt");
    writeFileSync(insideFile, "ok", "utf8");

    const outsideFile = path.join(outsideDir, "secret.txt");
    writeFileSync(outsideFile, "secret", "utf8");

    const escapeLink = path.join(realRoot, "escape-link.txt");
    symlinkSync(outsideFile, escapeLink);

    const danglingEscape = path.join(realRoot, "dangling-escape.txt");
    symlinkSync(path.join(outsideDir, "future-secret.txt"), danglingEscape);

    // Same root accessed through a symlink matches realpath root.
    expect(isWithinRoot(insideFile, linkedRoot)).toBe(true);
    expect(isWithinRoot(path.join(linkedRoot, "inside.txt"), realRoot)).toBe(true);
    expect(isWithinRoot(path.join(linkedRoot, "new-dir", "new-file.txt"), realRoot)).toBe(true);

    // Symlinks pointing outside the root are rejected even when inside the workspace directory.
    expect(isWithinRoot(escapeLink, realRoot)).toBe(false);
    expect(isWithinRoot(danglingEscape, realRoot)).toBe(false);

    // Lexical-only mode ignores symlinks when explicitly requested.
    expect(isWithinRoot(escapeLink, realRoot, { canonicalize: false })).toBe(true);
    expect(canonicalPathOrResolved(danglingEscape)).toBe(
      path.join(canonicalizePath(outsideDir), "future-secret.txt"),
    );
  });

  test("resolves relative dangling symlinks inside symlinked directories against the real directory", () => {
    const base = createTempDir();
    const realRoot = path.join(base, "workspace");
    const nestedDir = path.join(realRoot, "a", "b");
    const outsideDir = path.join(base, "outside");
    const outsideTargetDir = path.join(outsideDir, "target-dir");
    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(outsideTargetDir, { recursive: true });

    const linkedDir = path.join(nestedDir, "linked-dir");
    symlinkSync(outsideTargetDir, linkedDir);

    const relativeDanglingLink = path.join(outsideTargetDir, "dangling.txt");
    symlinkSync("../future-secret.txt", relativeDanglingLink);

    const candidateViaSymlinkDir = path.join(linkedDir, "dangling.txt");
    expect(canonicalizePath(candidateViaSymlinkDir)).toBe(
      path.join(canonicalizePath(outsideDir), "future-secret.txt"),
    );
    expect(isWithinRoot(candidateViaSymlinkDir, realRoot)).toBe(false);
  });

  test("throws ELOOP and fails closed on symlink cycles and dangling symlink loops", () => {
    const base = createTempDir();
    const realRoot = path.join(base, "workspace");
    mkdirSync(realRoot, { recursive: true });

    const loopA = path.join(realRoot, "loop-a");
    const loopB = path.join(realRoot, "loop-b");
    symlinkSync(loopB, loopA);
    symlinkSync(loopA, loopB);

    expect(() => canonicalizePath(loopA)).toThrowError(expect.objectContaining({ code: "ELOOP" }));
    expect(isWithinRoot(loopA, realRoot)).toBe(false);

    // A self-referential dangling symlink through a non-existent segment returns ENOENT
    // from realpathSync, exercising the explicit MAX_SYMLINK_HOPS ELOOP guard.
    const danglingLoop = path.join(realRoot, "dangling-loop");
    symlinkSync("missing/../dangling-loop", danglingLoop);

    expect(() => canonicalizePath(danglingLoop)).toThrowError(
      expect.objectContaining({ code: "ELOOP" }),
    );
    expect(isWithinRoot(danglingLoop, realRoot)).toBe(false);
  });
});

describe("isInsideSpiritManagedUserArea", () => {
  test("handles symlinked spiritDataDir and userAgentsDir consistently", () => {
    const base = createTempDir();
    const realSpiritData = path.join(base, "real-spirit-data");
    const realUserAgents = path.join(base, "real-agents");
    mkdirSync(path.join(realSpiritData, "plans"), { recursive: true });
    mkdirSync(path.join(realSpiritData, "skills"), { recursive: true });
    mkdirSync(path.join(realUserAgents, "skills"), { recursive: true });

    const linkedSpiritData = path.join(base, "linked-spirit-data");
    const linkedUserAgents = path.join(base, "linked-agents");
    symlinkSync(realSpiritData, linkedSpiritData);
    symlinkSync(realUserAgents, linkedUserAgents);

    const planFile = path.join(realSpiritData, "plans", "plan-1.md");
    const skillFile = path.join(realUserAgents, "skills", "my-skill", "SKILL.md");
    const userRules = path.join(realSpiritData, "AGENTS.md");
    const configFile = path.join(realSpiritData, "config.json");

    writeFileSync(planFile, "# Plan", "utf8");
    writeFileSync(userRules, "# Rules", "utf8");
    writeFileSync(configFile, "{}", "utf8");

    const context = {
      spiritDataDir: linkedSpiritData,
      userAgentsDir: linkedUserAgents,
    };

    expect(isInsideSpiritManagedUserArea(planFile, context)).toBe(true);
    expect(isInsideSpiritManagedUserArea(skillFile, context)).toBe(true);
    expect(isInsideSpiritManagedUserArea(userRules, context)).toBe(true);
    expect(isInsideSpiritManagedUserArea(configFile, context)).toBe(false);

    // Fails closed on dangling relative escapes inside symlinked subdirs and symlink loops.
    const outsideDir = path.join(base, "outside");
    const outsideSubdir = path.join(outsideDir, "sub");
    mkdirSync(outsideSubdir, { recursive: true });
    symlinkSync(outsideSubdir, path.join(realSpiritData, "plans", "linked-sub"));
    symlinkSync("../escaped-plan.md", path.join(outsideSubdir, "dangling.md"));
    expect(
      isInsideSpiritManagedUserArea(
        path.join(linkedSpiritData, "plans", "linked-sub", "dangling.md"),
        context,
      ),
    ).toBe(false);

    const planLoop = path.join(realSpiritData, "plans", "loop.md");
    symlinkSync("missing/../loop.md", planLoop);
    expect(isInsideSpiritManagedUserArea(planLoop, context)).toBe(false);
  });
});
