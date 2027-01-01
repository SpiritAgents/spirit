import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { resolveProduct } from "../../packages/product/schema.ts";
import { generateProductContent, renderProductText } from "./generate-content.mjs";

const manifest = JSON.parse(await readFile(new URL("../../product.json", import.meta.url), "utf8"));
const fixture = {
  ...manifest,
  name: 'Example "Name" & {Docs}',
  websiteOrigin: "http://127.0.0.1:9411",
  downloadOrigin: "http://127.0.0.1:9412",
};
const products = {
  current: resolveProduct(fixture, "dev"),
  stable: resolveProduct(fixture, "stable"),
  dev: resolveProduct(fixture, "dev"),
};

test("templates use independently selected qualities and origins", () => {
  assert.equal(
    renderProductText(
      "{{product.stable.userDataFolderName}} {{product.dev.userDataFolderName}} {{product.quality}}",
      products,
    ),
    `${products.stable.userDataFolderName} ${products.dev.userDataFolderName} dev`,
  );
  assert.equal(renderProductText("{{product.downloadOrigin}}", products), fixture.downloadOrigin);
  assert.equal(renderProductText("{{product.websiteOrigin|host}}", products), "127.0.0.1:9411");
});

test("invalid template fields, filters, and scopes fail explicitly", async () => {
  assert.throws(
    () => renderProductText("{{product.missing}}", products),
    /Unknown product template field/,
  );
  assert.throws(
    () => renderProductText("{{product.name|missing}}", products),
    /Unknown product template filter/,
  );
  await assert.rejects(
    generateProductContent({ scope: "unknown" }),
    /Unknown product content scope/,
  );
});

test("reports the first stale page and stops writing at the first invalid template", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "product-content-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docs = path.join(root, "apps/site/content/docs");
  const output = path.join(root, "apps/site/.generated/product/docs");
  await mkdir(docs, { recursive: true });
  await writeFile(path.join(root, "product.json"), JSON.stringify(fixture));
  await writeFile(path.join(docs, "a.md"), "first");
  await writeFile(path.join(docs, "b.md"), "{{product.missing}}");
  await writeFile(path.join(docs, "c.md"), "last");

  const options = { root, scope: "site" };
  await assert.rejects(
    generateProductContent({ ...options, check: true }),
    /Stale product content: .*a\.md/,
  );
  await assert.rejects(readFile(path.join(output, "a.md")), { code: "ENOENT" });
  await assert.rejects(generateProductContent(options), /Unknown product template field/);
  assert.equal(await readFile(path.join(output, "a.md"), "utf8"), "first");
  await assert.rejects(readFile(path.join(output, "c.md")), { code: "ENOENT" });
});

test("renders templates into separate output trees and removes obsolete pages", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "product-content-"));
  const document = '---\ntitle: "{{product.name}} guide"\n---\n# {{product.name|mdx}}\n\n```text\n{{product.downloadOrigin}}\n```\n';
  const metadata = '{"title": "Docs", "pages": ["index"]}\n';
  const docs = "apps/site/content/docs/en-US";
  const output = "apps/site/.generated/product/docs/en-US";
  const builtIns = "packages/extensions/dist/resources/built-in";
  const sources = {
    "product.json": JSON.stringify(fixture),
    [`${docs}/index.mdx`]: document,
    [`${docs}/meta.json`]: metadata,
    "packages/extensions/built-in/skills/example/SKILL.md": "# {{product.quality}}\n",
    "packages/extensions/built-in/marketplace.template.json": '{"owner":"{{product.name}}"}\n',
  };
  const read = (filename) => readFile(path.join(root, filename), "utf8");
  try {
    for (const [filename, text] of Object.entries(sources)) {
      await mkdir(path.dirname(path.join(root, filename)), { recursive: true });
      await writeFile(path.join(root, filename), text);
    }
    for (const quality of ["stable", "dev"]) {
      await generateProductContent({ root, quality });
      const mdx = await read(`${output}/index.mdx`);
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(mdx);
      assert.equal(parse(frontmatter[1]).title, `${fixture.name} guide`);
      assert.match(mdx, /&amp; &#123;Docs&#125;/);
      assert.ok(mdx.includes(`\`\`\`text\n${fixture.downloadOrigin}\n\`\`\``));
      assert.equal(await read(`${output}/meta.json`), metadata);
      assert.equal(await read(`${builtIns}/skills/example/SKILL.md`), `# ${quality}\n`);
      assert.equal(JSON.parse(await read(`${builtIns}/marketplace.template.json`)).owner, fixture.name);
      await generateProductContent({ root, quality, check: true });
    }
    for (const [filename, text] of Object.entries(sources)) {
      assert.equal(await read(filename), text);
    }
    await unlink(path.join(root, docs, "index.mdx"));
    await generateProductContent({ root, scope: "site" });
    await assert.rejects(read(`${output}/index.mdx`), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
