type ToolCall = { id?: string; name: string; arguments: object };

export function response(
  text: string,
  tool?: ToolCall | ToolCall[],
  inputTokens = 10,
  details?: { cached: number; reasoning: number },
): Response {
  const tools = tool ? (Array.isArray(tool) ? tool : [tool]) : [];
  const delta = tools.length
    ? {
        tool_calls: tools.map((entry, index) => ({
          index,
          id: entry.id ?? `call-${entry.name}${tools.length > 1 ? `-${index}` : ""}`,
          type: "function",
          function: { name: entry.name, arguments: JSON.stringify(entry.arguments) },
        })),
      }
    : { content: text };
  const chunk = {
    id: "fixture-completion",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: tools.length ? "tool_calls" : "stop" }],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: 5,
      total_tokens: inputTokens + 5,
      ...(details && {
        prompt_tokens_details: { cached_tokens: details.cached },
        completion_tokens_details: { reasoning_tokens: details.reasoning },
      }),
    },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

// The fixture only sees wire messages. Route the final requested output shape
// separately from the scripted agent replies, even when the prefix contains JSON.
function lastInstruction(request: { messages?: unknown }): string {
  const content = Array.isArray(request.messages) ? request.messages.at(-1)?.content : undefined;
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content.map((part) => part.text).join("");
}

export function isTitleRequest(request: { messages?: unknown }): boolean {
  return lastInstruction(request).includes('{"title":');
}

export function isWorktreeNamingRequest(request: { messages?: unknown }): boolean {
  return lastInstruction(request).includes('{"worktreeName":');
}

export function titleResponse(title = ""): Response {
  return response(JSON.stringify({ title }));
}

export function worktreeResponse(names: { worktreeName: string; branchName: string }): Response {
  return response(JSON.stringify(names));
}
