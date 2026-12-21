import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { webCodeSplittingGroups } from "../vite.config.ts";

function matchCodeSplittingGroup(moduleId) {
  const sorted = [...webCodeSplittingGroups].sort(
    (left, right) => (right.priority ?? 0) - (left.priority ?? 0),
  );
  for (const group of sorted) {
    if (group.test instanceof RegExp && group.test.test(moduleId)) {
      return group.name;
    }
  }
  return undefined;
}

describe("webCodeSplittingGroups", () => {
  test("leaves Monaco basic-languages un-merged for per-language lazy loading", () => {
    for (const language of ["python", "rust", "abap", "wgsl", "sql"]) {
      assert.equal(
        matchCodeSplittingGroup(
          `/repo/node_modules/monaco-editor/esm/vs/basic-languages/${language}/${language}.js`,
        ),
        undefined,
      );
    }
  });

  test("isolates KaTeX JS and adapters from vendor-markdown while keeping katex.min.css standalone", () => {
    assert.equal(matchCodeSplittingGroup("/repo/node_modules/katex/dist/katex.min.css"), undefined);
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/katex/dist/katex.mjs"),
      "vendor-katex",
    );
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/@streamdown/math/dist/index.js"),
      "vendor-katex",
    );
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/rehype-katex/lib/index.js"),
      "vendor-katex",
    );
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/streamdown/dist/index.js"),
      "vendor-markdown",
    );
    const shikiPriority = webCodeSplittingGroups.find(
      (group) => group.name === "vendor-shiki-core",
    )?.priority;
    const markdownPriority = webCodeSplittingGroups.find(
      (group) => group.name === "vendor-markdown",
    )?.priority;
    assert.ok((shikiPriority ?? 0) > (markdownPriority ?? 0));
  });

  test("consolidates shared UI/icon/app modules without capturing lazy rendering, locales, or demo modules", () => {
    assert.equal(matchCodeSplittingGroup("\0vite/preload-helper.js"), "vendor-react");
    assert.equal(matchCodeSplittingGroup("/repo/node_modules/clsx/dist/clsx.mjs"), "vendor-ui");
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/tailwind-merge/dist/bundle-mjs.mjs"),
      "vendor-ui",
    );
    assert.equal(matchCodeSplittingGroup("/repo/packages/ui/dist/button.js"), "vendor-ui");
    assert.equal(
      matchCodeSplittingGroup("/repo/packages/ui/dist/rendering/file-picker-path.js"),
      "vendor-ui",
    );
    assert.equal(matchCodeSplittingGroup("/repo/packages/icons/dist/plus.js"), "vendor-ui");
    assert.equal(
      matchCodeSplittingGroup("/repo/node_modules/lucide-react/dist/esm/icons/x.js"),
      "vendor-ui",
    );
    assert.equal(matchCodeSplittingGroup("/repo/apps/web/src/lib/safe-storage.ts"), "shared-app");
    assert.equal(matchCodeSplittingGroup("/repo/packages/api/dist/types.js"), "shared-app");

    for (const lazyModule of [
      "/repo/packages/ui/dist/rendering/index.js",
      "/repo/packages/ui/dist/rendering/spirit-streamdown-markdown.js",
      "/repo/packages/ui/dist/rendering/markdown-mermaid-block.js",
      "/repo/packages/ui/dist/rendering/spirit-shiki-code-plugin.js",
      "/repo/packages/ui/dist/rendering/diff-line-highlight.js",
      "/repo/packages/ui/dist/rendering/unified-diff-code-view.js",
      "/repo/packages/i18n/dist/locales/zh-Hans-CN.json",
      "/repo/apps/web/src/lib/compaction-ui-demo.ts",
      "/repo/apps/web/src/lib/monaco-shiki.ts",
      "/repo/apps/web/src/lib/mcp-apps/pane-state.ts",
      "/repo/apps/web/src/lib/workspace-tool-tabs.ts",
    ]) {
      assert.equal(
        matchCodeSplittingGroup(lazyModule),
        undefined,
        `${lazyModule} must remain lazy`,
      );
    }
  });
});
