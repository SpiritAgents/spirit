import {
  normalizeLocalizedToolCardHeadlines,
  normalizeToolCardHeadlineCopy,
  type LocalizedToolCardHeadlines,
  type ToolCardHeadlineCopy,
} from "@spiritagent/provider";
import { z } from "zod";
import { isRecord } from "../json-guards.js";

export const SPIRIT_TOOL_CARD_KEY = "spirit/toolCard";

const argument = z
  .string()
  .min(1)
  .max(256)
  .refine((path) => path.split(".").every((key) => key.length > 0));
const text = z.string().max(160);
const headlineText = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(80));
const headlineCopy = z.object({
  default: headlineText,
  running: headlineText.optional(),
  succeeded: headlineText.optional(),
});
const localeKey = z
  .string()
  .max(64)
  .regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8})*$/u);
const part = z.union([
  text,
  z
    .object({
      argument,
      minimumDigits: z.number().int().min(1).max(8).optional(),
      labels: z.array(text).min(1).max(64).optional(),
    })
    .refine((entry) => !(entry.labels && entry.minimumDigits)),
]);
const details = z
  .array(
    z.object({
      when: z.object({ argument, equals: z.union([text, z.number(), z.boolean()]) }).optional(),
      parts: z.array(part).min(1).max(16),
    }),
  )
  .max(16);
const localizedDetails = z
  .custom<Record<string, unknown>>((value) => isRecord(value) && Object.keys(value).length <= 16)
  .pipe(z.record(localeKey, details));
const localizedHeadlines = z
  .custom<Record<string, unknown>>((value) => isRecord(value) && Object.keys(value).length <= 16)
  .pipe(z.record(localeKey, headlineCopy));
const declaration = z
  .object({
    action: z.enum(["create", "edit", "delete"]).optional(),
    artifact: z.enum(["image", "video"]).optional(),
    headline: headlineCopy.optional(),
    localizedHeadlines: localizedHeadlines.optional(),
    titleArguments: z.array(argument).min(1).max(8).optional(),
    resultDetail: argument.optional(),
    details: details.optional(),
    localizedDetails: localizedDetails.optional(),
  })
  .refine(
    (entry) =>
      Boolean(entry.headline) || (Boolean(entry.action) && Boolean(entry.titleArguments?.length)),
  );

export type McpToolCard = z.infer<typeof declaration>;

/** Only this compact, resolved value travels with the call across host boundaries. */
export type McpToolCardSummary = {
  artifact?: "image" | "video";
  action?: NonNullable<McpToolCard["action"]>;
  headlines?: LocalizedToolCardHeadlines;
  title?: string;
  detail?: string;
  localizedDetails?: Record<string, string>;
};

export function parseMcpToolCardMeta(meta: unknown): McpToolCard | undefined {
  if (!isRecord(meta) || !Object.hasOwn(meta, SPIRIT_TOOL_CARD_KEY)) return undefined;
  const parsed = declaration.safeParse(meta[SPIRIT_TOOL_CARD_KEY]);
  return parsed.success ? parsed.data : undefined;
}

function readArgument(args: unknown, path: string): unknown {
  let value = args;
  for (const key of path.split(".")) {
    if (Array.isArray(value)) {
      if (!/^\d+$/u.test(key)) return undefined;
      const index = Number(key);
      if (!Number.isSafeInteger(index) || index < 0 || index >= value.length) return undefined;
      value = value[index];
      continue;
    }
    if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

function clip(value: string, limit: number): string {
  // Bound allocation even for long multi-byte input strings.
  return Array.from(value.slice(0, limit * 2))
    .slice(0, limit)
    .join("");
}

function displayPart(args: unknown, value: z.infer<typeof part>): string | undefined {
  if (typeof value === "string") return value;
  const field = readArgument(args, value.argument);
  if (value.labels || value.minimumDigits) {
    if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) return undefined;
    if (value.labels) return value.labels[field];
    return String(field).padStart(value.minimumDigits ?? 1, "0");
  }
  if (typeof field === "string" || typeof field === "number" || typeof field === "boolean") {
    return (
      clip(
        String(field)
          .trim()
          .split(/[\r\n]/u, 1)[0] ?? "",
        160,
      ) || undefined
    );
  }
  return undefined;
}

export function resolveMcpToolCardResultDetail(
  card: McpToolCard,
  result: unknown,
): string | undefined {
  if (!card.resultDetail || !isRecord(result) || result.isError === true) return undefined;
  return displayPart(result.structuredContent, { argument: card.resultDetail });
}

function resolveDetail(variants: z.infer<typeof details> | undefined, args: unknown) {
  for (const { when, parts } of variants ?? []) {
    if (when && readArgument(args, when.argument) !== when.equals) continue;
    const values = parts.map((entry) => displayPart(args, entry));
    if (values.includes(undefined)) continue;
    const detail = values
      .join("")
      .replace(/[\r\n]+/gu, " ")
      .trim();
    if (detail) return clip(detail, 160);
  }
  return undefined;
}

/** The display declaration never invokes the tool or sends arguments to the server. */
export function resolveMcpToolCard(
  card: McpToolCard,
  args: unknown,
): McpToolCardSummary | undefined {
  const title = card.titleArguments
    ?.map((path) => readArgument(args, path))
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()))
    ?.trim()
    .split(/[\r\n]/u, 1)[0]
    ?.trim();

  let headlines: LocalizedToolCardHeadlines | undefined;
  if (card.headline || card.localizedHeadlines) {
    const rawHeadlines: Record<string, ToolCardHeadlineCopy> = {};
    if (card.headline) {
      const normalized = normalizeToolCardHeadlineCopy(card.headline);
      if (normalized) rawHeadlines["en-US"] = normalized;
    }
    for (const [locale, copy] of Object.entries(card.localizedHeadlines ?? {})) {
      const normalized = normalizeToolCardHeadlineCopy(copy);
      if (normalized) rawHeadlines[locale] = normalized;
    }
    headlines = normalizeLocalizedToolCardHeadlines(rawHeadlines);
  }

  if (!headlines && !title) return undefined;

  const summary: McpToolCardSummary = {
    ...(card.action ? { action: card.action } : {}),
    ...(card.artifact ? { artifact: card.artifact } : {}),
    ...(headlines ? { headlines } : {}),
    ...(title ? { title: clip(title, 80) } : {}),
  };
  const detail = resolveDetail(card.details, args);
  if (detail) summary.detail = detail;
  for (const [locale, variants] of Object.entries(card.localizedDetails ?? {})) {
    const localized = resolveDetail(variants, args);
    if (localized) (summary.localizedDetails ??= {})[locale] = localized;
  }
  return summary;
}
