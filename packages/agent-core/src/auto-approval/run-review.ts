import type { ProviderJsonSchemaCapability, ResolvedModelProfile } from "@spiritagent/provider";

import { buildAutoApprovalReviewPrompt } from "./prompt.js";
import { AUTO_APPROVAL_REVIEW_JSON_SCHEMA, AUTO_APPROVAL_REVIEW_SCHEMA_NAME } from "./schema.js";
import type { ToolAutoReviewInput, ToolAutoReviewResult } from "./types.js";

export function normalizeAutoApprovalReviewResult(
  value: { allow?: unknown; reason?: unknown } | undefined,
): ToolAutoReviewResult | undefined {
  if (!value || typeof value.allow !== "boolean") {
    return undefined;
  }
  const reason = typeof value.reason === "string" ? value.reason.trim() : "";
  if (!reason) {
    return undefined;
  }
  return { allow: value.allow, reason };
}

/** Runs auto-approval review directly through a provider `jsonSchema` capability. */
export async function runAutoApprovalReviewWithProvider(input: {
  jsonSchema: ProviderJsonSchemaCapability;
  modelName: string;
  profile: ResolvedModelProfile | undefined;
  reviewInput: ToolAutoReviewInput;
  systemSections?: Array<string | undefined>;
  signal?: AbortSignal;
}): Promise<ToolAutoReviewResult | undefined> {
  try {
    const system = (input.systemSections ?? []).filter(
      (section): section is string => typeof section === "string" && section.trim().length > 0,
    );
    const response = await input.jsonSchema.generate({
      purpose: "utility",
      model: { name: input.modelName, profile: input.profile },
      ...(system.length > 0 ? { system } : {}),
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: buildAutoApprovalReviewPrompt(input.reviewInput) }],
        },
      ],
      schemaName: AUTO_APPROVAL_REVIEW_SCHEMA_NAME,
      schema: AUTO_APPROVAL_REVIEW_JSON_SCHEMA,
      signal: input.signal ?? new AbortController().signal,
    });
    const value =
      typeof response.value === "object" && response.value !== null
        ? (response.value as { allow?: unknown; reason?: unknown })
        : undefined;
    return normalizeAutoApprovalReviewResult(value);
  } catch {
    return undefined;
  }
}
