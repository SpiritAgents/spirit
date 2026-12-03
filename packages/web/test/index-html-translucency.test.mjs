import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, test } from "vitest";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const indexHtml = readFileSync(path.join(webRoot, "index.html"), "utf8");
const inlineScriptMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
if (!inlineScriptMatch) {
  throw new Error("Expected inline boot script in packages/web/index.html");
}
const inlineBootScript = inlineScriptMatch[1];

function runBootScript(spiritDesktop) {
  const classes = new Set();
  const dataset = {};
  const sandbox = {
    window: {
      ...(spiritDesktop ? { spiritDesktop } : {}),
      matchMedia: () => ({ matches: false }),
    },
    document: {
      documentElement: {
        classList: {
          add: (...names) => {
            for (const name of names) {
              classes.add(name);
            }
          },
          remove: (...names) => {
            for (const name of names) {
              classes.delete(name);
            }
          },
          contains: (name) => classes.has(name),
        },
        dataset,
      },
    },
    localStorage: {
      getItem: () => null,
    },
  };
  vm.runInNewContext(inlineBootScript, sandbox);
  return { classes, dataset };
}

describe("index.html first-frame translucency boot script", () => {
  test("does not apply spirit-desktop-translucency when preference is off on macOS or Windows", () => {
    for (const platform of ["darwin", "win32"]) {
      const { classes } = runBootScript({
        platform,
        readTranslucency: () => "off",
        readOsPrefersDark: () => false,
      });
      assert.equal(classes.has("spirit-desktop-native"), true);
      assert.equal(classes.has("spirit-desktop-translucency"), false);
    }
  });

  test("applies spirit-desktop-translucency when preference is sidebar or all on supported platforms", () => {
    for (const platform of ["darwin", "win32"]) {
      for (const pref of ["sidebar", "all"]) {
        const { classes } = runBootScript({
          platform,
          readTranslucency: () => pref,
          readOsPrefersDark: () => false,
        });
        assert.equal(classes.has("spirit-desktop-translucency"), true);
      }
    }
  });

  test("does not apply spirit-desktop-translucency on unsupported platforms such as Linux", () => {
    const { classes } = runBootScript({
      platform: "linux",
      readTranslucency: () => "all",
      readOsPrefersDark: () => false,
    });
    assert.equal(classes.has("spirit-desktop-native"), true);
    assert.equal(classes.has("spirit-desktop-translucency"), false);
  });

  test("falls back to translucency enabled when readTranslucency throws on supported platforms", () => {
    const { classes } = runBootScript({
      platform: "darwin",
      readTranslucency: () => {
        throw new Error("IPC unavailable");
      },
      readOsPrefersDark: () => false,
    });
    assert.equal(classes.has("spirit-desktop-translucency"), true);
  });

  test("leaves root untouched when running outside Electron", () => {
    const { classes } = runBootScript(undefined);
    assert.equal(classes.size, 0);
  });
});
