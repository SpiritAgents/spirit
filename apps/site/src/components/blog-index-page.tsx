"use client";

import { Search } from "@spiritagent/icons";
import { Button } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";
import { EmptyCard } from "@spiritagent/ui/empty";
import { Rss, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { BlogCoverImage } from "@/components/blog-cover-image";
import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { useI18n } from "@/i18n/provider";
import { BLOG_CATEGORIES, type BlogCategoryId } from "@/lib/blog-schema";
import { filterBlogPosts, formatBlogDate, type BlogPostSummary } from "@/lib/blog-utils";
import { MAIN_CONTENT_ID, SITE_FRAME_CLASS } from "@/lib/site-layout";
import {
  FONT_WEIGHT_MEDIUM,
  HERO_HEADING_RHYTHM,
  SUBDISPLAY_HEADING_RHYTHM,
} from "@/lib/typography";

type BlogIndexPageProps = {
  posts: readonly BlogPostSummary[];
};

export function BlogIndexPage({ posts }: BlogIndexPageProps) {
  const { locale, messages, localizedPath } = useI18n();
  const copy = messages.blog;
  const [selectedCategory, setSelectedCategory] = useState<BlogCategoryId | "all">("all");
  const [query, setQuery] = useState("");

  const filteredPosts = useMemo(
    () => filterBlogPosts(posts, selectedCategory, query),
    [posts, selectedCategory, query],
  );

  const isDefaultView = selectedCategory === "all" && query.trim().length === 0;
  const featuredPost = isDefaultView ? filteredPosts[0] : undefined;
  const gridPosts = featuredPost ? filteredPosts.slice(1) : filteredPosts;

  return (
    <>
      <SiteNav />
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="relative z-10 min-h-dvh bg-background outline-none"
      >
        <section
          className={`${SITE_FRAME_CLASS} mx-auto pt-28 pb-24 sm:pt-36 sm:pb-32 lg:pt-44`}
          aria-label={copy.sectionAria}
        >
          <header className="text-start">
            <h1
              className={`text-[1.75rem] ${HERO_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[2.15rem]`}
            >
              {copy.title}
            </h1>
          </header>

          {/* Minimal borderless filter + search + icon-only RSS feed link */}
          <div className="mt-7 flex flex-col gap-4 sm:mt-8 md:flex-row md:items-center md:justify-between">
            <div
              role="group"
              aria-label={copy.categoryFilterAria}
              className="flex flex-wrap items-center gap-1.5"
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                shape="pill"
                aria-pressed={selectedCategory === "all"}
                onClick={() => setSelectedCategory("all")}
                className={cn(
                  "h-8 px-3.5 text-[13px] transition-colors",
                  selectedCategory === "all"
                    ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                    : "text-foreground/60 hover:bg-muted/80 hover:text-foreground dark:hover:bg-white/[0.07]",
                )}
              >
                {copy.allCategories}
              </Button>
              {BLOG_CATEGORIES.map((category) => {
                const active = selectedCategory === category;
                return (
                  <Button
                    key={category}
                    type="button"
                    variant="ghost"
                    size="sm"
                    shape="pill"
                    aria-pressed={active}
                    onClick={() => setSelectedCategory(category)}
                    className={cn(
                      "h-8 px-3.5 text-[13px] transition-colors",
                      active
                        ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                        : "text-foreground/60 hover:bg-muted/80 hover:text-foreground dark:hover:bg-white/[0.07]",
                    )}
                  >
                    {copy.categories[category]}
                  </Button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex w-full items-center sm:w-60">
                <Search
                  strokeWidth={1.75}
                  aria-hidden
                  className="pointer-events-none absolute start-3 size-3.5 text-foreground/42"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={copy.searchPlaceholder}
                  aria-label={copy.searchPlaceholder}
                  className="h-8 w-full rounded-full bg-muted/75 pe-8 ps-8 text-[13px] text-foreground outline-none transition-colors placeholder:text-foreground/42 focus:bg-muted dark:bg-white/[0.06] dark:focus:bg-white/[0.1] [&::-webkit-search-cancel-button]:appearance-none"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={copy.clearSearch}
                    className="absolute end-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-foreground/48 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <X className="size-3.5" strokeWidth={1.75} aria-hidden />
                  </button>
                ) : null}
              </div>

              <Button
                asChild
                variant="ghost"
                size="icon"
                shape="pill"
                className="size-8 bg-muted/75 text-foreground/66 hover:bg-muted hover:text-foreground dark:bg-white/[0.06] dark:hover:bg-white/[0.1]"
              >
                <a href={localizedPath("/blog/rss.xml")} aria-label={copy.rss} title={copy.rss}>
                  <Rss className="size-3.5" strokeWidth={1.75} aria-hidden />
                </a>
              </Button>
            </div>
          </div>

          {/* Post listing */}
          {posts.length === 0 ? (
            <div className="mt-16">
              <EmptyCard title={copy.noPostsTitle} description={copy.noPostsDescription} />
            </div>
          ) : filteredPosts.length === 0 ? (
            <div className="mt-16">
              <EmptyCard
                title={copy.emptyTitle}
                description={copy.emptyDescription}
                action={{
                  label: copy.resetFilters,
                  onClick: () => {
                    setSelectedCategory("all");
                    setQuery("");
                  },
                }}
              />
            </div>
          ) : (
            <div className="mt-12 space-y-16 sm:mt-14 sm:space-y-20">
              {featuredPost ? (
                <article lang={featuredPost.contentLocale}>
                  <Link
                    href={localizedPath(`/blog/${featuredPost.slug}`)}
                    className="group grid gap-6 outline-none lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)] lg:items-center lg:gap-12"
                  >
                    <div className="overflow-hidden rounded-[6px] bg-muted dark:bg-[#111111]">
                      <BlogCoverImage
                        cover={featuredPost.cover}
                        coverDark={featuredPost.coverDark}
                        className="aspect-[16/10] w-full"
                      />
                    </div>
                    <div className="space-y-3 text-start">
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/48">
                        <span className="text-foreground/72">
                          {copy.categories[featuredPost.category]}
                        </span>
                        <time dateTime={featuredPost.date}>
                          {formatBlogDate(featuredPost.date, locale)}
                        </time>
                        <span>{copy.minRead(featuredPost.readingMinutes)}</span>
                      </p>
                      <h2
                        className={`line-clamp-2 text-[1.35rem] ${SUBDISPLAY_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground transition-colors group-hover:text-foreground/78 sm:text-[1.6rem]`}
                      >
                        {featuredPost.title}
                      </h2>
                      <p className="text-[0.95rem] leading-relaxed text-foreground/62 sm:text-[1rem]">
                        {featuredPost.description}
                      </p>
                    </div>
                  </Link>
                </article>
              ) : null}

              {gridPosts.length > 0 ? (
                <div className="grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
                  {gridPosts.map((post) => (
                    <article key={post.slug} lang={post.contentLocale} className="min-w-0">
                      <Link
                        href={localizedPath(`/blog/${post.slug}`)}
                        className="group flex flex-col gap-4 outline-none"
                      >
                        <div className="overflow-hidden rounded-[6px] bg-muted dark:bg-[#111111]">
                          <BlogCoverImage
                            cover={post.cover}
                            coverDark={post.coverDark}
                            className="aspect-[16/10] w-full"
                          />
                        </div>
                        <div className="space-y-2 text-start">
                          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/48">
                            <span className="text-foreground/72">
                              {copy.categories[post.category]}
                            </span>
                            <time dateTime={post.date}>{formatBlogDate(post.date, locale)}</time>
                            <span>{copy.minRead(post.readingMinutes)}</span>
                          </p>
                          <h2
                            className={`line-clamp-2 min-h-[calc(2em*var(--subdisplay-heading-leading))] text-[1.05rem] ${SUBDISPLAY_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground transition-colors group-hover:text-foreground/78 sm:text-[1.15rem]`}
                          >
                            {post.title}
                          </h2>
                          <p className="line-clamp-2 text-sm leading-relaxed text-foreground/60">
                            {post.description}
                          </p>
                        </div>
                      </Link>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
