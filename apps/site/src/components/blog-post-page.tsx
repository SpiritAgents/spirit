"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { useI18n } from "@/i18n/provider";
import { formatBlogDate, type BlogPostSummary } from "@/lib/blog-utils";
import { MAIN_CONTENT_ID, SITE_FRAME_CLASS } from "@/lib/site-layout";
import { FONT_WEIGHT_MEDIUM, HERO_HEADING_RHYTHM } from "@/lib/typography";

type BlogPostPageProps = {
  post: BlogPostSummary;
  children: ReactNode;
};

export function BlogPostPage({ post, children }: BlogPostPageProps) {
  const { locale, messages, localizedPath } = useI18n();
  const copy = messages.blog;

  return (
    <>
      <SiteNav />
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="relative z-10 min-h-dvh bg-background outline-none"
      >
        <article
          lang={post.contentLocale}
          className={`${SITE_FRAME_CLASS} mx-auto pt-28 pb-24 sm:pt-36 sm:pb-32 lg:pt-44`}
        >
          <div className="max-w-3xl">
            {/* Left-aligned gray "Blog / Category" breadcrumb */}
            <nav aria-label={copy.eyebrow} className="text-sm text-foreground/48">
              <Link
                href={localizedPath("/blog")}
                className="transition-colors hover:text-foreground focus-visible:underline focus-visible:underline-offset-4"
              >
                {copy.eyebrow}
              </Link>
              <span className="mx-1.5 text-foreground/30" aria-hidden>
                /
              </span>
              <span>{copy.categories[post.category]}</span>
            </nav>

            <h1
              className={`mt-4 text-[2.1rem] ${HERO_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[2.85rem]`}
            >
              {post.title}
            </h1>

            <p className="mt-5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-sm text-foreground/48">
              <span className="text-foreground/72">{post.author}</span>
              <time dateTime={post.date}>{formatBlogDate(post.date, locale)}</time>
              <span>{copy.minRead(post.readingMinutes)}</span>
            </p>
          </div>

          <div
            data-blog-prose
            className="prose mt-10 max-w-[44rem] text-[1rem] leading-[1.8] sm:mt-12 sm:text-[1.05rem]"
          >
            {children}
          </div>
        </article>
      </main>
      <SiteFooter />
    </>
  );
}
