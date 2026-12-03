import type { ProviderJsonSchemaCapability, ResolvedModelProfile } from "@spiritagent/provider";
import {
  CODE_COMPLETION_JSON_SCHEMA,
  CODE_COMPLETION_SCHEMA_NAME,
  validateCodeCompletionOutput,
  type CodeCompletionResult,
} from "./core/index.js";

import type { FormattedRecentEdits } from "./edit-journal.js";
import { buildCodeCompletionSystemSections, buildCodeCompletionUserPrompt } from "./prompts.js";
import type { CodeCompletionRequestContext, CodeCompletionSource } from "./types.js";

export interface LlmCodeCompletionDependencies {
  jsonSchema: ProviderJsonSchemaCapability;
  modelName: string;
  providerDisplayName?: string;
  profile?: ResolvedModelProfile | undefined;
}

export class LlmCodeCompletionSource implements CodeCompletionSource {
  constructor(private readonly dependencies: LlmCodeCompletionDependencies) {}

  async suggest(
    context: CodeCompletionRequestContext,
    recentEdits: FormattedRecentEdits,
  ): Promise<CodeCompletionResult | null> {
    const userPrompt = buildCodeCompletionUserPrompt({
      context,
      recentEditsText: recentEdits.text,
      recentEditsTruncated: recentEdits.truncated,
    });
    const system = buildCodeCompletionSystemSections(
      this.dependencies.modelName,
      this.dependencies.providerDisplayName,
    ).filter(
      (section): section is string => typeof section === "string" && section.trim().length > 0,
    );
    const result = await this.dependencies.jsonSchema.generate({
      purpose: "code-completion",
      model: { name: this.dependencies.modelName, profile: this.dependencies.profile },
      ...(system.length > 0 ? { system } : {}),
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: userPrompt }],
        },
      ],
      schemaName: CODE_COMPLETION_SCHEMA_NAME,
      schema: CODE_COMPLETION_JSON_SCHEMA,
      signal: context.signal ?? new AbortController().signal,
    });

    const validated = validateCodeCompletionOutput(result.value);
    if (!validated) {
      return null;
    }
    return validated;
  }
}
