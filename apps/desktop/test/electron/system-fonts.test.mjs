import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  createSystemFontsLoader,
  parseFontconfigFamilyOutput,
} from "../../electron/system-fonts.ts";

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

  test("extracts unique families from macOS and Windows font lists", async () => {
    const macLoader = createSystemFontsLoader({
      platform: "darwin",
      runCommand: async () => {
        return {
          stdout: JSON.stringify({
            SPFontsDataType: [
              { typefaces: [{ family: "SF Pro" }, { family: "Menlo" }, { family: "SF Pro" }] },
            ],
          }),
        };
      },
    });

    assert.deepEqual(await macLoader.listSystemFonts(), ["Menlo", "SF Pro"]);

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

  test("deduplicates concurrent in-flight subprocesses into a single invocation", async () => {
    let invocations = 0;
    let resolveCommand;
    const loader = createSystemFontsLoader({
      platform: "darwin",
      runCommand: () => {
        invocations += 1;
        return new Promise((resolve) => {
          resolveCommand = resolve;
        });
      },
    });

    const p1 = loader.listSystemFonts();
    const p2 = loader.listSystemFonts();
    const p3 = loader.listSystemFonts();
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
    const loader = createSystemFontsLoader({
      platform: "darwin",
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
  });
});
