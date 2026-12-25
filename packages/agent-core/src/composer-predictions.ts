import type { ProviderChatCapability, ProviderUsage } from "@spiritagent/provider";
import { sampleFork, type ForkRequestContext } from "./request-fork.js";

const schema = {
  type: "object",
  properties: { suggestion: { type: ["string", "null"] } },
  required: ["suggestion"],
  additionalProperties: false,
};

const instruction = `This is an application-generated request, not a message from the user.
Predict the single message this user is most likely to send next. It will appear in their empty composer for them to accept, edit, or ignore.
Use the entire conversation, especially the user's goals, constraints, reactions, and what they may want to do with the latest result. Write in their own language and style. Do not invent observations, preferences or new goals. If no concrete next message is supported, set suggestion to null.
Use one natural line of at most 240 characters. Do not explain, continue the task, or call tools.
Return only JSON matching this schema:
${JSON.stringify(schema)}`;

export interface ComposerPredictionResult {
  suggestion: string | null;
  outcome: "suggested" | "abstained" | "invalid" | "tool" | "failed" | "cancelled";
  usage?: ProviderUsage;
}

export function parseComposerPrediction(text: string): string | null | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("suggestion" in value) ||
    Object.keys(value).length !== 1
  )
    return undefined;
  const suggestion = value.suggestion;
  if (suggestion === null) return null;
  if (typeof suggestion !== "string" || /[\p{Cc}\u2028\u2029]/u.test(suggestion)) return undefined;
  const line = suggestion.trim();
  return line && Array.from(line).length <= 240 ? line : undefined;
}

export async function sampleComposerPrediction(
  chat: ProviderChatCapability,
  context: ForkRequestContext,
  signal: AbortSignal,
): Promise<ComposerPredictionResult> {
  const sample = await sampleFork(chat, context, "composer-prediction", instruction, signal);
  const usage = sample.usage ? { usage: sample.usage } : {};
  if (sample.outcome !== "text") return { suggestion: null, outcome: sample.outcome, ...usage };
  const suggestion = parseComposerPrediction(sample.text);
  return {
    suggestion: suggestion ?? null,
    outcome: suggestion === undefined ? "invalid" : suggestion === null ? "abstained" : "suggested",
    ...usage,
  };
}
