import type { ProviderChatCapability } from "@spiritagent/provider";

import { createProviderDemoRuntime, printSmokeSection } from "../shared/index.js";

async function main(): Promise<void> {
  let turnIndex = 0;
  const fakeChat: ProviderChatCapability = {
    async *streamTurn() {
      turnIndex += 1;
      if (turnIndex === 1) {
        yield {
          type: "finish",
          result: {
            assistant: {
              role: "assistant",
              content: [],
              toolCalls: [
                {
                  id: "call_provider_runtime_1",
                  name: "demo_lookup",
                  arguments: { query: "Spirit migration" },
                  rawArguments: '{"query":"Spirit migration"}',
                },
              ],
            },
            usage: { inputTokens: 10, outputTokens: 5 },
            finishReason: "tool-calls",
          },
        };
        return;
      }

      yield { type: "text-delta", delta: "RUNTIME_OK" };
      yield {
        type: "finish",
        result: {
          assistant: {
            role: "assistant",
            content: [{ type: "text", text: "RUNTIME_OK" }],
          },
          usage: { inputTokens: 20, outputTokens: 4 },
          finishReason: "stop",
        },
      };
    },
  };

  const runtime = createProviderDemoRuntime({
    model: "demo-runtime-model",
    chat: fakeChat,
  });

  const result = await runtime.submitUserTurn(
    'First call demo_lookup exactly once with query "Spirit migration". After the tool result is returned, answer with exactly "RUNTIME_OK" and nothing else.',
  );

  printSmokeSection("provider runtime smoke result", result);

  if (result.kind !== "completed") {
    throw new Error(
      `provider runtime smoke did not complete the turn loop, current result: ${result.kind}`,
    );
  }

  if (result.assistantText.trim() !== "RUNTIME_OK") {
    throw new Error(
      `provider runtime smoke expected RUNTIME_OK, got: ${JSON.stringify(result.assistantText)}`,
    );
  }

  printSmokeSection("provider runtime history snapshot", runtime.history());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`provider runtime smoke failed: ${message}`);
  process.exitCode = 1;
});
