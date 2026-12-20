import type { Metadata } from "next";

import { BlogIndexPage } from "@/components/blog-index-page";
import { getBlogPosts } from "@/lib/blog-loader";
import { buildPageMetadata } from "@/lib/page-metadata";

type PageProps = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  return buildPageMetadata(locale, "blog");
}

export default async function LocaleBlogPage({ params }: PageProps) {
  const { locale } = await params;
  const posts = await getBlogPosts(locale);
  return <BlogIndexPage posts={posts} />;
}
