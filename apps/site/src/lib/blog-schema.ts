import { product } from "@spiritagent/product";
import type { StandardSchemaV1 } from "@standard-schema/spec";

export const BLOG_CATEGORIES = ["engineering", "product", "research"] as const;

export type BlogCategoryId = (typeof BLOG_CATEGORIES)[number];

export type BlogFrontmatter = {
  title: string;
  description: string;
  date: string;
  category: BlogCategoryId;
  author: string;
  cover?: string;
  coverDark?: string;
  ogImage?: string;
  og: boolean;
  readingTime?: number;
  draft: boolean;
};

const BLOG_CATEGORY_SET = new Set<string>(BLOG_CATEGORIES);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateValue(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (ISO_DATE_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

function parseOptionalString(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Zero-dependency Standard Schema v1 validator for Blog MDX frontmatter.
 * Used directly by `fumadocs-mdx` `defineCollections`.
 */
export const blogFrontmatterSchema: StandardSchemaV1<unknown, BlogFrontmatter> = {
  "~standard": {
    version: 1,
    vendor: "spirit-site",
    validate(input: unknown): StandardSchemaV1.Result<BlogFrontmatter> {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        return { issues: [{ message: "Frontmatter must be an object." }] };
      }

      const raw = input as Record<string, unknown>;
      const issues: StandardSchemaV1.Issue[] = [];

      const title = typeof raw.title === "string" ? raw.title.trim() : "";
      if (!title) {
        issues.push({ message: "title must be a non-empty string", path: ["title"] });
      }

      const description = typeof raw.description === "string" ? raw.description.trim() : "";
      if (!description) {
        issues.push({ message: "description must be a non-empty string", path: ["description"] });
      }

      const date = parseDateValue(raw.date);
      if (!date) {
        issues.push({ message: "date must be a valid YYYY-MM-DD value", path: ["date"] });
      }

      const categoryRaw = typeof raw.category === "string" ? raw.category.trim() : "";
      if (!BLOG_CATEGORY_SET.has(categoryRaw)) {
        issues.push({
          message: `category must be one of: ${BLOG_CATEGORIES.join(", ")}`,
          path: ["category"],
        });
      }

      const authorParsed = parseOptionalString(raw.author);
      if (authorParsed === null) {
        issues.push({ message: "author must be a string", path: ["author"] });
      }

      const cover = parseOptionalString(raw.cover);
      if (cover === null) {
        issues.push({ message: "cover must be a string path", path: ["cover"] });
      }

      const coverDark = parseOptionalString(raw.coverDark);
      if (coverDark === null) {
        issues.push({ message: "coverDark must be a string path", path: ["coverDark"] });
      }

      const ogImage = parseOptionalString(raw.ogImage);
      if (ogImage === null) {
        issues.push({ message: "ogImage must be a string path", path: ["ogImage"] });
      }

      let og = true;
      if (raw.og !== undefined) {
        if (typeof raw.og !== "boolean") {
          issues.push({ message: "og must be a boolean", path: ["og"] });
        } else {
          og = raw.og;
        }
      }

      let readingTime: number | undefined;
      if (raw.readingTime !== undefined) {
        if (
          typeof raw.readingTime !== "number" ||
          !Number.isFinite(raw.readingTime) ||
          raw.readingTime <= 0
        ) {
          issues.push({ message: "readingTime must be a positive number", path: ["readingTime"] });
        } else {
          readingTime = Math.max(1, Math.round(raw.readingTime));
        }
      }

      let draft = false;
      if (raw.draft !== undefined) {
        if (typeof raw.draft !== "boolean") {
          issues.push({ message: "draft must be a boolean", path: ["draft"] });
        } else {
          draft = raw.draft;
        }
      }

      if (issues.length > 0) {
        return { issues };
      }

      return {
        value: {
          title,
          description,
          date: date!,
          category: categoryRaw as BlogCategoryId,
          author: authorParsed ?? `${product.name} Team`,
          ...(cover ? { cover } : {}),
          ...(coverDark ? { coverDark } : {}),
          ...(ogImage ? { ogImage } : {}),
          og,
          ...(readingTime !== undefined ? { readingTime } : {}),
          draft,
        },
      };
    },
  },
};
