import type { ProviderJsonSchemaCapability, ResolvedModelProfile } from "@spiritagent/provider";
import {
  runAutoApprovalReview,
  runAutoApprovalReviewWithProvider,
} from "../auto-approval/run-review.js";
import type { ToolAutoReviewInput, ToolAutoReviewResult } from "../auto-approval/types.js";
import type { LlmTransportConfig } from "../provider-config.js";
import { buildSpiritCoreHostPrompt } from "../tool-agent.js";
import { createJsonSchemaTransport } from "../transport-factory.js";

/** When the CLI has no separate lightweight config, reuse the current transport's active model. */
export function createCliAutoApprovalReviewer(
  config: LlmTransportConfig,
  providerId?: string,
): (input: ToolAutoReviewInput) => Promise<ToolAutoReviewResult | undefined> {
  return async (input) => {
    if (!config.apiKey?.trim()) {
      return undefined;
    }
    const transport = createJsonSchemaTransport(config);
    return runAutoApprovalReview(transport, config, input, {
      systemSections: [buildSpiritCoreHostPrompt(config.model, providerId)],
    });
  };
}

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
