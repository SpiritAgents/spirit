import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse as parseYaml } from "yaml";

const { blogFrontmatterSchema } = (await import(
  new URL("../src/lib/blog-schema.ts", import.meta.url).href
)) as typeof import("@/lib/blog-schema");
const {
  buildBlogRssXml,
  estimateReadingMinutes,
  filterBlogPosts,
  mergeLocaleBlogPosts,
} = (await import(
  new URL("../src/lib/blog-utils.ts", import.meta.url).href
)) as typeof import("@/lib/blog-utils");
const { SUPPORTED_LOCALES } = (await import(
  new URL("../src/i18n/config.ts", import.meta.url).href
)) as typeof import("@/i18n/config");

test("Resources menu and footer include localized /blog navigation link", () => {
  const navMenusSource = readFileSync(
    new URL("../src/lib/site-nav-menus.ts", import.meta.url),
    "utf8",
  );
  const footerSource = readFileSync(
    new URL("../src/components/site-footer.tsx", import.meta.url),
    "utf8",
  );

  assert.match(navMenusSource, /href:\s*localizedPath\("\/blog"\)/);
  assert.match(navMenusSource, /label:\s*nav\.blog/);
  assert.match(footerSource, /href:\s*localizedPath\("\/blog"\)/);
});

test("blogFrontmatterSchema validates metadata, normalizes Date objects, and supports dual covers and custom OG", async () => {
  const valid = await blogFrontmatterSchema["~standard"].validate({
    title: "Release Notes",
    description: "Summary of the release.",
    date: new Date("2026-12-10T00:00:00Z"),
    category: "engineering",
    cover: "/blog/sample-light.svg",
    coverDark: "/blog/sample-dark.svg",
    ogImage: "/blog/sample-og.png",
  });
  assert.ok(!("issues" in valid), "expected valid frontmatter");
  assert.equal(valid.value.date, "2026-12-10");
  assert.equal(valid.value.author, "Spirit Team");
  assert.equal(valid.value.cover, "/blog/sample-light.svg");
  assert.equal(valid.value.coverDark, "/blog/sample-dark.svg");
  assert.equal(valid.value.ogImage, "/blog/sample-og.png");
  assert.equal(valid.value.og, true);
  assert.equal(valid.value.draft, false);

  const invalid = await blogFrontmatterSchema["~standard"].validate({
    title: "",
    description: "Desc",
    date: "not-a-date",
    category: "unknown",
  });
  assert.ok("issues" in invalid && (invalid.issues?.length ?? 0) >= 3);
});

test("mergeLocaleBlogPosts falls back to en-US for untranslated posts, filters drafts, and sorts newest first", () => {
  const enPosts = [
    {
      slug: "post-a",
      title: "Post A (EN)",
      description: "First post",
      date: "2026-11-01",
      category: "engineering" as const,
      author: "Spirit Team",
      og: true,
      readingMinutes: 4,
      draft: false,
      contentLocale: "en-US",
    },
    {
      slug: "post-b",
      title: "Post B (EN)",
      description: "Second post",
      date: "2026-12-01",
      category: "research" as const,
      author: "Spirit Team",
      og: true,
      readingMinutes: 6,
      draft: false,
      contentLocale: "en-US",
    },
    {
      slug: "draft-post",
      title: "Draft Post",
      description: "Unpublished",
      date: "2026-12-15",
      category: "product" as const,
      author: "Spirit Team",
      og: true,
      readingMinutes: 3,
      draft: true,
      contentLocale: "en-US",
    },
  ];
  const zhPosts = [
    {
      ...enPosts[0],
      title: "Post A (ZH)",
      contentLocale: "zh-Hans-CN",
    },
  ];

  const merged = mergeLocaleBlogPosts(enPosts, zhPosts, false);
  assert.deepEqual(
    merged.map((p) => [p.slug, p.title, p.contentLocale]),
    [
      ["post-b", "Post B (EN)", "en-US"],
      ["post-a", "Post A (ZH)", "zh-Hans-CN"],
    ],
  );

  const withDrafts = mergeLocaleBlogPosts(enPosts, zhPosts, true);
  assert.equal(withDrafts.length, 3);
  assert.equal(withDrafts[0]?.slug, "draft-post");

  assert.equal(filterBlogPosts(merged, "research", "").length, 1);
  assert.equal(filterBlogPosts(merged, "all", "Post A").length, 1);
  assert.equal(filterBlogPosts(merged, "all", "nonexistent-xyz").length, 0);
});

test("estimateReadingMinutes handles English, CJK, and fenced code blocks", () => {
  const shortText = "Short update.";
  assert.equal(estimateReadingMinutes(shortText), 1);

  const englishBody = "word ".repeat(660);
  assert.equal(estimateReadingMinutes(englishBody), 3);

  const cjkBody = "测试内容".repeat(160);
  assert.equal(estimateReadingMinutes(cjkBody), 2);
});

test("buildBlogRssXml emits valid escaped RSS 2.0 XML with atom self link and enclosure", () => {
  const xml = buildBlogRssXml({
    siteOrigin: "https://spiritagent.app",
    locale: "en-US",
    blogUrl: "https://spiritagent.app/en-US/blog",
    feedUrl: "https://spiritagent.app/en-US/blog/rss.xml",
    title: "Spirit Blog",
    description: "Engineering & Product notes",
    categoryLabels: { engineering: "Engineering", product: "Product", research: "Research" },
    posts: [
      {
        slug: "sample-post",
        title: "Fast & Safe <Runtime>",
        description: "Details about runtime & safety.",
        date: "2026-12-10",
        category: "engineering",
        author: "Spirit Team",
        cover: "/blog/sample-light.svg",
        og: true,
        readingMinutes: 5,
        draft: false,
        contentLocale: "en-US",
      },
    ],
  });

  assert.ok(xml.includes('<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">'));
  assert.ok(xml.includes("Fast &amp; Safe &lt;Runtime&gt;"));
  assert.ok(
    xml.includes(
      '<atom:link href="https://spiritagent.app/en-US/blog/rss.xml" rel="self" type="application/rss+xml" />',
    ),
  );
  assert.ok(
    xml.includes(
      '<enclosure url="https://spiritagent.app/blog/sample-light.svg" length="0" type="image/svg+xml" />',
    ),
  );
  assert.ok(xml.includes("<pubDate>Thu, 10 Dec 2026 00:00:00 GMT</pubDate>"));
});

test("all committed MDX blog posts pass frontmatter schema validation and reference existing covers", async () => {
  const blogRoot = new URL("../content/blog/", import.meta.url);
  if (!existsSync(blogRoot)) {
    return;
  }
  const localeDirs = readdirSync(blogRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  for (const localeDir of localeDirs) {
    const dirUrl = new URL(`${localeDir}/`, blogRoot);
    const mdxFiles = readdirSync(dirUrl).filter((file) => file.endsWith(".mdx"));
    for (const file of mdxFiles) {
      const raw = readFileSync(new URL(file, dirUrl), "utf8");
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
      assert.ok(match, `${localeDir}/${file}: missing YAML frontmatter`);
      const parsed = parseYaml(match[1]);
      const result = await blogFrontmatterSchema["~standard"].validate(parsed);
      assert.ok(
        !("issues" in result),
        `${localeDir}/${file}: invalid frontmatter: ${"issues" in result ? JSON.stringify(result.issues) : ""}`,
      );
      for (const asset of [result.value.cover, result.value.coverDark, result.value.ogImage]) {
        if (asset?.startsWith("/")) {
          const publicUrl = new URL(`../public${asset}`, import.meta.url);
          assert.ok(existsSync(publicUrl), `${localeDir}/${file}: missing public asset ${asset}`);
        }
      }
    }
  }
});

test("all 11 site locales define blog copy with {{minutes}} interpolation and no ellipsis on placeholder", () => {
  for (const locale of SUPPORTED_LOCALES) {
    const raw = JSON.parse(
      readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), "utf8"),
    ) as {
      hero?: { nav?: { blog?: string } };
      blog?: { minRead?: string; searchPlaceholder?: string; eyebrow?: string };
    };
    assert.ok(raw.hero?.nav?.blog?.trim(), `${locale}: missing hero.nav.blog`);
    assert.ok(raw.blog?.eyebrow?.trim(), `${locale}: missing blog.eyebrow`);
    assert.ok(
      raw.blog?.minRead?.includes("{{minutes}}"),
      `${locale}: blog.minRead must contain {{minutes}} placeholder`,
    );
    assert.ok(
      raw.blog?.searchPlaceholder &&
        !raw.blog.searchPlaceholder.endsWith("…") &&
        !raw.blog.searchPlaceholder.endsWith("..."),
      `${locale}: blog.searchPlaceholder must not end with an ellipsis`,
    );
  }
});
