import type {
  ProviderChatCapability,
  ProviderTurnRequest,
  ProviderUsage,
} from "@spiritagent/provider";

export type ComposerPredictionContext = Omit<ProviderTurnRequest, "signal" | "purpose">;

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

// Consume the provider directly. The normal streaming runtime can execute a tool
// as soon as its arguments are complete, before the terminal response arrives.
export async function sampleComposerPrediction(
  chat: ProviderChatCapability,
  context: ComposerPredictionContext,
  signal: AbortSignal,
): Promise<ComposerPredictionResult> {
  let usage: ProviderUsage | undefined;
  const result = (
    outcome: ComposerPredictionResult["outcome"],
    suggestion: string | null = null,
  ): ComposerPredictionResult => ({ outcome, suggestion, ...(usage ? { usage } : {}) });
  if (signal.aborted) return result("cancelled");
  try {
    for await (const event of chat.streamTurn({
      ...context,
      purpose: "composer-prediction",
      signal,
      messages: [
        ...context.messages,
        { role: "user", content: [{ type: "text", text: instruction }] },
      ],
    })) {
      if (signal.aborted) return result("cancelled");
      if (event.type === "usage") usage = event.usage;
      else if (event.type === "error") return result("failed");
      else if (event.type === "finish") {
        usage = event.result.usage;
        const { assistant, finishReason } = event.result;
        if (
          assistant.toolCalls?.length ||
          assistant.content.some((p) => p.type === "tool-call" || p.type === "provider-tool") ||
          finishReason === "tool-calls"
        )
          return result("tool");
        if (finishReason !== "stop") return result("invalid");
        const value = parseComposerPrediction(
          assistant.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
        );
        return value === undefined
          ? result("invalid")
          : value === null
            ? result("abstained")
            : result("suggested", value);
      } else if (event.type !== "text-delta" && event.type !== "reasoning-delta")
        return result("tool");
    }
  } catch {
    return result(signal.aborted ? "cancelled" : "failed");
  }
  return result("failed");
}
