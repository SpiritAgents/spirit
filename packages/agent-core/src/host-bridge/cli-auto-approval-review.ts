import type { ProviderJsonSchemaCapability, ResolvedModelProfile } from "@spiritagent/provider";
import { runAutoApprovalReviewWithProvider } from "../auto-approval/run-review.js";
import type { ToolAutoReviewInput, ToolAutoReviewResult } from "../auto-approval/types.js";
import { buildSpiritCoreHostPrompt } from "../tool-agent.js";

/** Provider-contract auto-approval reviewer that works for API key, OAuth, IAM, and ADC instances alike. */
export function createProviderAutoApprovalReviewer(options: {
  jsonSchema: ProviderJsonSchemaCapability;
  modelName: string;
  providerDisplayName?: string;
  profile: ResolvedModelProfile | undefined;
}): (input: ToolAutoReviewInput) => Promise<ToolAutoReviewResult | undefined> {
  return async (reviewInput) =>
    runAutoApprovalReviewWithProvider({
      jsonSchema: options.jsonSchema,
      modelName: options.modelName,
      profile: options.profile,
      reviewInput,
      systemSections: [buildSpiritCoreHostPrompt(options.modelName, options.providerDisplayName)],
    });
}
