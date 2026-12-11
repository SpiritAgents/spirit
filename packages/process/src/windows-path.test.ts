import { describe, expect, test } from "vitest";

import {
  buildWindowsCommandCandidates,
  isWindowsPlatform,
  resolveWindowsCommandOnPath,
  resolveWindowsExecutableCandidate,
  splitWindowsPathEntries,
  splitWindowsPathExtEntries,
} from "./windows-path.js";

describe("windows-path", () => {
  test("splits PATH and PATHEXT entries cleanly", () => {
    expect(splitWindowsPathEntries(undefined)).toEqual([]);
    expect(splitWindowsPathEntries(" C:\\Tools ; ; D:\\Bin\\ ")).toEqual([
      "C:\\Tools",
      "D:\\Bin\\",
    ]);
    expect(
      splitWindowsPathEntries(' "C:\\Program Files\\Tools" ; "D:\\Bin\\" ; "" ; "  " ; E:\\Other '),
    ).toEqual(["C:\\Program Files\\Tools", "D:\\Bin\\", "E:\\Other"]);

    expect(splitWindowsPathExtEntries(undefined)).toEqual([".com", ".exe", ".cmd", ".bat"]);
    expect(splitWindowsPathExtEntries(".EXE;.CMD;.exe;")).toEqual([".exe", ".cmd"]);
  });

  test("builds deduplicated Windows command candidates", () => {
    expect(
      buildWindowsCommandCandidates(
        "pyright-langserver",
        ["C:\\Bin\\", "C:\\Bin"],
        [".cmd", ".exe"],
      ),
    ).toEqual(["C:\\Bin\\pyright-langserver.cmd", "C:\\Bin\\pyright-langserver.exe"]);

    expect(
      buildWindowsCommandCandidates("C:\\Tools\\server.exe", ["C:\\Bin"], [".cmd", ".exe"]),
    ).toEqual(["C:\\Tools\\server.exe"]);

    expect(buildWindowsCommandCandidates("   ", ["C:\\Bin"], [".exe"])).toEqual([]);
  });

  test("resolves Windows executable candidates with extension expansion", async () => {
    const existing = new Set(["C:\\Tools\\mcp-server.cmd"]);
    const exists = async (candidate: string) => existing.has(candidate);

    expect(
      await resolveWindowsExecutableCandidate("C:\\Tools\\mcp-server", {
        platform: "win32",
        extensions: [".cmd", ".exe", ".bat"],
        exists,
      }),
    ).toBe("C:\\Tools\\mcp-server.cmd");

    expect(
      await resolveWindowsExecutableCandidate("C:\\Tools\\mcp-server", {
        platform: "darwin",
        exists,
      }),
    ).toBeUndefined();
  });

  test("resolves Windows commands across PATH and PATHEXT", async () => {
    const existing = new Set(["D:\\Bin\\tool.exe", "C:\\Program Files\\Tools\\quoted-tool.exe"]);
    expect(
      await resolveWindowsCommandOnPath("tool", {
        platform: "win32",
        env: { Path: "C:\\First;D:\\Bin", PATHEXT: ".CMD;.EXE" },
        exists: async (candidate) => existing.has(candidate),
      }),
    ).toBe("D:\\Bin\\tool.exe");

    expect(
      await resolveWindowsCommandOnPath("quoted-tool", {
        platform: "win32",
        env: { Path: '"C:\\Program Files\\Tools\\";D:\\Bin', PATHEXT: ".CMD;.EXE" },
        exists: async (candidate) => existing.has(candidate),
      }),
    ).toBe("C:\\Program Files\\Tools\\quoted-tool.exe");

    expect(isWindowsPlatform("win32")).toBe(true);
    expect(isWindowsPlatform("linux")).toBe(false);
  });
});
