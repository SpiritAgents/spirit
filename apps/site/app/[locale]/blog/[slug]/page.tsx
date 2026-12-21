import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BlogPostPage } from "@/components/blog-post-page";
import { getMDXComponents } from "@/components/mdx";
import { getAllBlogSlugs, getBlogPost } from "@/lib/blog-loader";
import { buildBlogPostMetadata } from "@/lib/page-metadata";

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
};

export function generateStaticParams() {
  return getAllBlogSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const post = await getBlogPost(slug, locale);
  if (!post) {
    return {};
  }
  return buildBlogPostMetadata(locale, post.summary);
}

export default async function LocaleBlogPostPage({ params }: PageProps) {
  const { locale, slug } = await params;
  const post = await getBlogPost(slug, locale);
  if (!post) {
    notFound();
  }
  const MDX = post.body;

  return (
    <BlogPostPage post={post.summary}>
      <MDX components={getMDXComponents()} />
    </BlogPostPage>
  );
}
