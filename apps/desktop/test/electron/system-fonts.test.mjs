import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test, vi } from "vitest";

import {
  createSystemFontsLoader,
  parseFontconfigFamilyOutput,
} from "../../electron/system-fonts.ts";

const builtAddonPath = path.resolve(
  import.meta.dirname,
  "../../dist-electron/native/spirit_desktop_appkit.node",
);

describe("parseFontconfigFamilyOutput", () => {
  test("splits comma-separated aliases, preserves escaped commas, and drops blank lines", () => {
    const output = [
      "DejaVu Sans,DejaVu Sans Condensed",
      "Noto Sans CJK SC,Noto Sans CJK SC Regular",
      "Custom\\, Family,  Inter  ",
      "   ",
      "",
    ].join("\n");

    assert.deepEqual(parseFontconfigFamilyOutput(output), [
      "DejaVu Sans",
      "DejaVu Sans Condensed",
      "Noto Sans CJK SC",
      "Noto Sans CJK SC Regular",
      "Custom, Family",
      "Inter",
    ]);
  });
});

describe("createSystemFontsLoader", () => {
  test("enumerates Linux fonts via fc-list : family and caches successful results", async () => {
    const calls = [];
    const loader = createSystemFontsLoader({
      platform: "linux",
      runCommand: async (file, args) => {
        calls.push({ file, args });
        return {
          stdout: "Ubuntu,Ubuntu Condensed\nDejaVu Sans\nUbuntu\n",
        };
      },
    });

    const first = await loader.listSystemFonts();
    const second = await loader.listSystemFonts();

    assert.deepEqual(first, ["DejaVu Sans", "Ubuntu", "Ubuntu Condensed"]);
    assert.deepEqual(second, first);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      file: "fc-list",
      args: [":", "family"],
    });
  });

  test("uses macOS native fast path without spawning system_profiler, normalizes, caches, and clears cache", async () => {
    let nativeCalls = 0;
    let subprocessCalls = 0;
    const loader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: async () => {
        nativeCalls += 1;
        return ["  SF Pro ", "Menlo", "SF Pro", "", "   ", "avenir"];
      },
      runCommand: async () => {
        subprocessCalls += 1;
        throw new Error("system_profiler should not be invoked when native enumeration succeeds");
      },
    });

    const first = await loader.listSystemFonts();
    const second = await loader.listSystemFonts();

    assert.deepEqual(first, ["avenir", "Menlo", "SF Pro"]);
    assert.equal(second, first);
    assert.equal(nativeCalls, 1);
    assert.equal(subprocessCalls, 0);

    loader.clearCache();
    const third = await loader.listSystemFonts();
    assert.deepEqual(third, ["avenir", "Menlo", "SF Pro"]);
    assert.equal(nativeCalls, 2);
    assert.equal(subprocessCalls, 0);
  });

  test("falls back to system_profiler on macOS when native addon is unavailable, empty, or throws", async () => {
    const expected = ["Menlo", "SF Pro"];
    const fallbackRunner = async () => ({
      stdout: JSON.stringify({
        SPFontsDataType: [
          { typefaces: [{ family: "SF Pro" }, { family: "Menlo" }, { family: "SF Pro" }] },
        ],
      }),
    });

    const missingLoader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: () => null,
      runCommand: fallbackRunner,
    });
    assert.deepEqual(await missingLoader.listSystemFonts(), expected);

    const emptyLoader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: async () => [],
      runCommand: fallbackRunner,
    });
    assert.deepEqual(await emptyLoader.listSystemFonts(), expected);

    const blankOnlyLoader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: async () => ["", "   "],
      runCommand: fallbackRunner,
    });
    assert.deepEqual(await blankOnlyLoader.listSystemFonts(), expected);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const throwingLoader = createSystemFontsLoader({
        platform: "darwin",
        listMacNativeFonts: async () => {
          throw new Error("CoreText unavailable");
        },
        runCommand: fallbackRunner,
      });
      assert.deepEqual(await throwingLoader.listSystemFonts(), expected);
      assert.equal(warnSpy.mock.calls.length, 1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("matches normalization, deduplication, and sorting between macOS native and system_profiler paths", async () => {
    const rawFamilies = ["  Menlo ", "PingFang SC", "Helvetica Neue", "Menlo", "arial", "  "];
    const nativeLoader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: async () => rawFamilies,
      runCommand: async () => {
        throw new Error("unexpected fallback");
      },
    });
    const profilerLoader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: () => null,
      runCommand: async () => ({
        stdout: JSON.stringify({
          SPFontsDataType: [{ typefaces: rawFamilies.map((family) => ({ family })) }],
        }),
      }),
    });

    assert.deepEqual(await nativeLoader.listSystemFonts(), await profilerLoader.listSystemFonts());
  });

  test("extracts unique families from Windows font lists", async () => {
    const winLoader = createSystemFontsLoader({
      platform: "win32",
      runCommand: async () => {
        return {
          stdout: JSON.stringify(["Segoe UI", "Consolas"]),
        };
      },
    });

    assert.deepEqual(await winLoader.listSystemFonts(), ["Consolas", "Segoe UI"]);
  });

  test("deduplicates concurrent in-flight native calls into a single invocation", async () => {
    let invocations = 0;
    let resolveNative;
    const loader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: () => {
        invocations += 1;
        return new Promise((resolve) => {
          resolveNative = resolve;
        });
      },
      runCommand: async () => {
        throw new Error("unexpected fallback");
      },
    });

    const p1 = loader.listSystemFonts();
    const p2 = loader.listSystemFonts();
    const p3 = loader.listSystemFonts();
    assert.equal(invocations, 1);

    resolveNative(["Helvetica Neue", "Menlo"]);

    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [
      ["Helvetica Neue", "Menlo"],
      ["Helvetica Neue", "Menlo"],
      ["Helvetica Neue", "Menlo"],
    ]);
    assert.equal(invocations, 1);
  });

  test("deduplicates concurrent in-flight subprocesses into a single invocation", async () => {
    let invocations = 0;
    let resolveCommand;
    let markCommandStarted;
    const commandStarted = new Promise((resolve) => {
      markCommandStarted = resolve;
    });
    const loader = createSystemFontsLoader({
      platform: "darwin",
      listMacNativeFonts: () => null,
      runCommand: () => {
        invocations += 1;
        markCommandStarted();
        return new Promise((resolve) => {
          resolveCommand = resolve;
        });
      },
    });

    const p1 = loader.listSystemFonts();
    const p2 = loader.listSystemFonts();
    const p3 = loader.listSystemFonts();
    await commandStarted;
    assert.equal(invocations, 1);

    resolveCommand({
      stdout: JSON.stringify({ SPFontsDataType: [{ family: "Helvetica Neue" }] }),
    });

    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [["Helvetica Neue"], ["Helvetica Neue"], ["Helvetica Neue"]]);
    assert.equal(invocations, 1);
  });

  test("rejects on subprocess failure without caching empty results so retries succeed", async () => {
    let attempt = 0;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const loader = createSystemFontsLoader({
        platform: "darwin",
        listMacNativeFonts: () => null,
        runCommand: async () => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error("ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
          }
          return {
            stdout: JSON.stringify({ SPFontsDataType: [{ family: "Inter" }] }),
          };
        },
      });

      await assert.rejects(() => loader.listSystemFonts(), /ERR_CHILD_PROCESS_STDIO_MAXBUFFER/);
      const recovered = await loader.listSystemFonts();
      assert.deepEqual(recovered, ["Inter"]);
      assert.equal(attempt, 2);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test.runIf(process.platform === "darwin" && fs.existsSync(builtAddonPath))(
    "loads built macOS CoreText addon and enumerates real system font families",
    async () => {
      const { listAvailableFontFamilies } =
        await import("../../dist-electron/electron/macos-appkit.js");
      const { createSystemFontsLoader: createCompiledLoader } =
        await import("../../dist-electron/electron/system-fonts.js");

      const rawFamilies = await listAvailableFontFamilies();
      assert.ok(Array.isArray(rawFamilies) && rawFamilies.length > 0);
      assert.ok(rawFamilies.every((name) => typeof name === "string" && name.length > 0));

      const loader = createCompiledLoader({
        platform: "darwin",
        runCommand: async () => {
          throw new Error("system_profiler fallback should not run when native addon is built");
        },
      });
      const fonts = await loader.listSystemFonts();
      assert.ok(fonts.length > 0);
      assert.ok(fonts.includes("Helvetica") || fonts.includes("Menlo") || fonts.includes("Geneva"));
    },
  );
});
