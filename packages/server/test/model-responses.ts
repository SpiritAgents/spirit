type ToolCall = { id?: string; name: string; arguments: object };

export function response(text: string, tool?: ToolCall | ToolCall[]): Response {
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
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

export function jsonSchemaResponse(payload: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      id: "fixture-json-schema",
      object: "chat.completion",
      created: 0,
      model: "fixture-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: JSON.stringify(payload) },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}
