import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

import { findIntraPackageCycles, runDomainBoundaryChecks } from "./check-domain-boundaries.mjs";
import { extractModuleSpecifiers } from "./lib/ts-module-specifiers.mjs";

function writeFixture(root, relPath, content) {
  const fullPath = join(root, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

test("extractModuleSpecifiers distinguishes value imports, type-only imports, re-exports, and comments", () => {
  const source = `
// import { fake } from "./commented";
/* export * from "./block-comment"; */
const literal = 'import { x } from "./string"';
const tmpl = \`import { y } from "./template"\`;
import "./side-effect";
import type { A } from "./type-decl";
import { type B, type C as D } from "./inline-all-types";
import { type E, valueF } from "./mixed-import";
import { type as typeValue } from "./value-named-type";
import DefaultVal, { type G } from "./default-plus-type";
export type { H } from "./reexport-type-decl";
export { type I, type J } from "./reexport-inline-types";
export { type K, valL } from "./reexport-mixed";
export * from "./reexport-all";
export type * as NS from "./reexport-type-star";
export { localOnly };
async function load() {
  void import("./chained").then((m) => m.default);
  void import("./caught").catch(() => null);
  return await import("./dynamic");
}
const jsxWithSelfClose = (x: any) => <Group render={(t) => <p>{t.a}</p>} />;
const jsxInlineDynamic = (<span>a</span>, import("./after-jsx"), <span>b</span>);
const jsxBeforeComment = <span>a</span>; // { note
export * from "./after-jsx-export";
type Lazy = import("./type-query").Foo;
`;

  const parsed = extractModuleSpecifiers(source);
  assert.deepEqual(parsed, [
    { kind: "import", specifier: "./side-effect", typeOnly: false },
    { kind: "import", specifier: "./type-decl", typeOnly: true },
    { kind: "import", specifier: "./inline-all-types", typeOnly: true },
    { kind: "import", specifier: "./mixed-import", typeOnly: false },
    { kind: "import", specifier: "./value-named-type", typeOnly: false },
    { kind: "import", specifier: "./default-plus-type", typeOnly: false },
    { kind: "export", specifier: "./reexport-type-decl", typeOnly: true },
    { kind: "export", specifier: "./reexport-inline-types", typeOnly: true },
    { kind: "export", specifier: "./reexport-mixed", typeOnly: false },
    { kind: "export", specifier: "./reexport-all", typeOnly: false },
    { kind: "export", specifier: "./reexport-type-star", typeOnly: true },
    { kind: "dynamic-import", specifier: "./chained", typeOnly: false },
    { kind: "dynamic-import", specifier: "./caught", typeOnly: false },
    { kind: "dynamic-import", specifier: "./dynamic", typeOnly: false },
    { kind: "dynamic-import", specifier: "./after-jsx", typeOnly: false },
    { kind: "export", specifier: "./after-jsx-export", typeOnly: false },
    { kind: "dynamic-import", specifier: "./type-query", typeOnly: true },
  ]);
});

test("detects relative, re-export, and alias cycles but ignores type-only edges", () => {
  const root = mkdtempSync(join(tmpdir(), "spirit-cycles-"));
  try {
    writeFixture(root, "packages/demo/package.json", JSON.stringify({ name: "@spiritagent/demo" }));
    writeFixture(root, "packages/demo/src/a.ts", `import { b } from "./b.js";\nexport const a = b;\n`);
    writeFixture(root, "packages/demo/src/b.ts", `export { a } from "./a.js";\nexport const b = 1;\n`);
    writeFixture(root, "packages/demo/src/t1.ts", `import { t2 } from "./t2.js";\nexport const t1 = t2;\n`);
    writeFixture(
      root,
      "packages/demo/src/t2.ts",
      `import { type T1 } from "./t1.js";\nexport const t2 = 1;\nexport type T2 = T1;\n`,
    );
    writeFixture(root, "apps/web/package.json", JSON.stringify({ name: "@spiritagent/web" }));
    writeFixture(root, "apps/web/src/x.tsx", `import { y } from "@/y";\nexport const x = y;\n`);
    writeFixture(root, "apps/web/src/y.tsx", `import { x } from "@/x";\nexport const y = x;\n`);

    const result = findIntraPackageCycles(root, []);
    assert.equal(result.violations.length, 2);
    const relResult = findIntraPackageCycles(relative(process.cwd(), root), []);
    assert.deepEqual(relResult.violations, result.violations);
    assert.ok(
      result.violations.some(
        (v) => v.includes("packages/demo/src/a.ts") && v.includes("packages/demo/src/b.ts"),
      ),
    );
    assert.ok(
      result.violations.some((v) => v.includes("apps/web/src/x.tsx") && v.includes("apps/web/src/y.tsx")),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("permits existing cycles to shrink but rejects expansion", () => {
  const root = mkdtempSync(join(tmpdir(), "spirit-cycles-allowlist-"));
  try {
    writeFixture(root, "packages/demo/package.json", JSON.stringify({ name: "@spiritagent/demo" }));
    writeFixture(root, "packages/demo/src/a.ts", `import { b } from "./b.js";\nexport const a = b;\n`);
    writeFixture(root, "packages/demo/src/b.ts", `import { a } from "./a.js";\nexport const b = a;\n`);

    const baseline = [["packages/demo/src/a.ts", "packages/demo/src/b.ts"]];
    const allowed = findIntraPackageCycles(root, baseline);
    assert.deepEqual(allowed.violations, []);
    assert.equal(allowed.detected.length, 1);
    assert.equal(allowed.detected[0].allowlisted, true);

    writeFixture(root, "packages/demo/src/b.ts", `import { c } from "./c.js";\nexport const b = c;\n`);
    writeFixture(root, "packages/demo/src/c.ts", `import { a } from "./a.js";\nexport const c = a;\n`);
    const expanded = findIntraPackageCycles(root, baseline);
    assert.equal(expanded.violations.length, 1);
    assert.match(expanded.violations[0], /packages\/demo\/src\/c\.ts/);

    writeFixture(root, "packages/demo/src/c.ts", `export const c = 1;\n`);
    const cleaned = findIntraPackageCycles(root, baseline);
    assert.deepEqual(cleaned.violations, []);
    assert.equal(cleaned.detected.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runDomainBoundaryChecks rejects extension runtime deps on extension-toolkit, SDK runtime deps, Node builtins in browser-safe closures, and Node oauth root in extension UI", () => {
  const root = mkdtempSync(join(tmpdir(), "spirit-boundaries-ext-"));
  try {
    writeFixture(
      root,
      "packages/extension-toolkit/package.json",
      JSON.stringify({ name: "@spiritagent/extension-toolkit" }),
    );
    writeFixture(
      root,
      "packages/extension-sdk/package.json",
      JSON.stringify({
        name: "@spiritagent/extension-sdk",
        dependencies: { "some-node-pkg": "1.0.0" },
      }),
    );
    writeFixture(
      root,
      "packages/extension-sdk/src/bad.ts",
      `import { randomBytes } from "node:crypto";\nexport const id = randomBytes(4);\n`,
    );
    writeFixture(
      root,
      "packages/extension-sdk/src/bad-type.ts",
      `import type { IncomingMessage } from "node:http";\nexport type Req = IncomingMessage;\n`,
    );
    writeFixture(
      root,
      "packages/oauth/package.json",
      JSON.stringify({ name: "@spiritagent/oauth" }),
    );
    writeFixture(
      root,
      "packages/oauth/src/ui.ts",
      `import type { ServerResponse } from "node:http";\nexport { helperValue } from "./ui-helper.js";\nexport type Res = ServerResponse;\n`,
    );
    writeFixture(
      root,
      "packages/oauth/src/ui-helper.ts",
      `import { createHash } from "node:crypto";\nexport const helperValue = createHash;\n`,
    );
    writeFixture(
      root,
      "extensions/demo/package.json",
      JSON.stringify({
        name: "@spiritagent/demo-ext",
        dependencies: {
          "@spiritagent/extension-toolkit": "workspace:*",
          "@spiritagent/oauth": "workspace:*",
        },
      }),
    );
    writeFixture(
      root,
      "extensions/demo/src/index.ts",
      `import type { Foo } from "@spiritagent/extension-toolkit";\nexport type Bar = Foo;\n`,
    );
    writeFixture(
      root,
      "extensions/demo/src/ui/authorize.tsx",
      `import { createOAuthMcpExtension } from "@spiritagent/oauth";\nimport { readFileSync } from "node:fs";\nexport const bad = [createOAuthMcpExtension, readFileSync];\n`,
    );
    writeFixture(
      root,
      "extensions/demo/src/ui/good.tsx",
      `import { deriveOAuthAuthorizationViewModel } from "@spiritagent/oauth/ui";\nexport const good = deriveOAuthAuthorizationViewModel;\n`,
    );
    writeFixture(
      root,
      "extensions/dev-only/package.json",
      JSON.stringify({
        name: "@spiritagent/dev-only-ext",
        devDependencies: { "@spiritagent/extension-toolkit": "workspace:*" },
      }),
    );
    writeFixture(root, "extensions/dev-only/src/index.ts", `export const ok = true;\n`);

    const { errors } = runDomainBoundaryChecks(root);
    assert.ok(
      errors.some((e) =>
        e.includes(
          "@spiritagent/extension-sdk must remain zero-dependency; found runtime dependencies: some-node-pkg",
        ),
      ),
      `expected extension-sdk zero-dependency error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "@spiritagent/demo-ext must not declare a runtime dependency on @spiritagent/extension-toolkit",
        ),
      ),
      `expected runtime dependency error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "extensions/demo/src/index.ts: extensions must not import @spiritagent/extension-toolkit",
        ),
      ),
      `expected extension source import error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "packages/extension-sdk/src/bad.ts: runtime-neutral contract must not import node:crypto",
        ),
      ),
      `expected extension-sdk Node builtin error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "packages/extension-sdk/src/bad-type.ts: runtime-neutral contract must not import node:http",
        ),
      ),
      `expected extension-sdk type-only Node builtin error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes("packages/oauth/src/ui.ts: runtime-neutral contract must not import node:http"),
      ),
      `expected oauth/ui type-only Node builtin error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "packages/oauth/src/ui-helper.ts (reachable from packages/oauth/src/ui.ts): runtime-neutral contract must not import node:crypto",
        ),
      ),
      `expected oauth/ui transitive helper Node builtin error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "extensions/demo/src/ui/authorize.tsx: extension UI must not import Node-only @spiritagent/oauth; use @spiritagent/oauth/ui",
        ),
      ),
      `expected extension UI oauth root error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      errors.some((e) =>
        e.includes(
          "extensions/demo/src/ui/authorize.tsx: extension UI must not import Node builtin node:fs",
        ),
      ),
      `expected extension UI Node builtin error, got: ${errors.join("\n")}`,
    );
    assert.ok(
      !errors.some((e) => e.includes("good.tsx")),
      `browser-safe @spiritagent/oauth/ui import should pass, got: ${errors.join("\n")}`,
    );
    assert.ok(
      !errors.some((e) => e.includes("dev-only")),
      `devDependencies-only CLI usage should not fail, got: ${errors.join("\n")}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reports normalized duplicates across package and site scans before import cycles", () => {
  const root = mkdtempSync(join(tmpdir(), "spirit-boundaries-duplicates-"));
  try {
    writeFixture(root, "packages/api/package.json", JSON.stringify({ name: "@spiritagent/api" }));
    writeFixture(root, "apps/site/package.json", JSON.stringify({ name: "@spiritagent/site" }));
    const source = 'import "./other.js";\n' + "// shared\n".repeat(29);
    writeFixture(root, "packages/api/src/shared.ts", source);
    writeFixture(root, "apps/site/src/shared.tsx", source.replaceAll("\n", "\r\n"));
    writeFixture(root, "apps/site/src/other.ts", 'export * from "./shared.js";\n');
    writeFixture(root, "packages/api/src/other.ts", 'import "node:fs";\n');
    writeFixture(root, "packages/api/src/ignored.spec.ts", source);
    writeFixture(root, "packages/api/src/dist/ignored.ts", source);
    writeFixture(root, "packages/api/src/short.ts", source.trimEnd());
    writeFixture(root, "apps/site/src/short.ts", source.trimEnd());

    assert.deepEqual(runDomainBoundaryChecks(root).errors, [
      "packages/api/src/other.ts: runtime-neutral contract must not import node:fs",
      "byte-identical duplicate files (>30 LOC): apps/site/src/shared.tsx, packages/api/src/shared.ts",
      "intra-package static import cycle in apps/site: apps/site/src/other.ts <-> apps/site/src/shared.tsx",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
