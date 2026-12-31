import type { ProviderChatCapability } from "@spiritagent/provider";
import { boundedErrorMessage } from "./errors.js";
import { wrapCompactContextBlock } from "./llm-context-block.js";
import type { LlmMessage } from "./ports.js";
import { sampleFork, type ForkRequestContext } from "./request-fork.js";
import {
  bodyAfterUserMessageMeta,
  senderThreadIdOfUserMessage,
} from "./runtime/user-turn-timestamp.js";
import { SESSION_TRANSCRIPT_READ_FILE_GUIDANCE } from "./tool-agent.js";

const schema = {
  type: "object",
  properties: { summary: { type: "string", minLength: 1 } },
  required: ["summary"],
  additionalProperties: false,
};

const instruction = [
  "Context compaction is in progress. Summarize this conversation for the language model that will continue the current task.",
  "Preserve key decisions, constraints, verified progress, failed approaches and outstanding work.",
  "The harness will keep the original user messages in order, followed by your summary and any available transcript reference.",
  "Return only JSON matching this schema:",
  JSON.stringify(schema),
].join("\n");

// Decode only complete JSON string characters. A delta may end inside an escape
// or a surrogate pair. The terminal response is validated independently.
function summaryStream(emit: (delta: string) => void) {
  let buffer = "";
  let started = false;
  let done = false;
  return (delta: string) => {
    if (done) return;
    buffer += delta;
    if (!started) {
      const prefix = /^\s*\{\s*"summary"\s*:\s*"/.exec(buffer);
      if (!prefix) return;
      buffer = buffer.slice(prefix[0].length);
      started = true;
    }
    let end = 0;
    while (end < buffer.length) {
      if (buffer[end] === '"') {
        done = true;
        break;
      }
      const width = buffer[end] === "\\" ? (buffer[end + 1] === "u" ? 6 : 2) : 1;
      if (end + width > buffer.length) break;
      end += width;
    }
    if (!end) return;
    let text: string;
    try {
      text = JSON.parse('"' + buffer.slice(0, end) + '"');
    } catch {
      done = true;
      return;
    }
    buffer = buffer.slice(end);
    if (/[\uD800-\uDBFF]$/.test(text)) {
      buffer = text.slice(-1) + buffer;
      text = text.slice(0, -1);
    }
    if (text) emit(text);
  };
}

export async function sampleCompactionSummary(
  chat: ProviderChatCapability,
  fork: ForkRequestContext,
  signal: AbortSignal,
  onProgress?: (delta: string) => void,
): Promise<string> {
  const result = await sampleFork(
    chat,
    fork,
    "compaction-summary",
    instruction,
    signal,
    onProgress && summaryStream(onProgress),
  );
  signal.throwIfAborted();
  if (result.outcome === "failed" && result.error)
    throw new Error(boundedErrorMessage(result.error));
  if (result.outcome !== "text") throw new Error("Incomplete compaction summary.");
  let value: unknown;
  try {
    value = JSON.parse(result.text);
  } catch {
    // Avoid including fragments of private history from parser errors.
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("summary" in value) ||
    Object.keys(value).length !== 1 ||
    typeof value.summary !== "string" ||
    !value.summary.trim()
  ) {
    throw new Error("Invalid compaction summary.");
  }
  return value.summary.trim();
}

const resumptionGuidance =
  "Your context has just been compacted. The original user messages have been preserved and the intervening work has been summarized. If the current task is unfinished, continue where you left off.";

export function buildCompactedHistory(
  history: readonly LlmMessage[],
  summary: string,
  transcriptDirPath?: string,
): LlmMessage[] {
  const retained: LlmMessage[] = [];
  for (const message of history) {
    if (message.role !== "user") continue;
    for (const part of message.content) {
      if (part.type !== "text" || part.source === "harness") continue;
      let text: string | undefined;
      if (part.source === "compacted-user") {
        // In multipart archives each retained submission included a two-newline separator.
        text =
          message.content.length > 1 && part.text.startsWith("\n\n")
            ? part.text.slice(2)
            : part.text;
      } else if (part.userTextStart !== undefined) {
        text = part.text.slice(part.userTextStart);
      } else if (part === message.content[0] && !senderThreadIdOfUserMessage(part.text)) {
        text = bodyAfterUserMessageMeta(part.text);
      }
      if (text) {
        retained.push({
          role: "user",
          content: [{ type: "text", text, source: "compacted-user" }],
        });
      }
    }
  }
  const sections = [resumptionGuidance, summary];
  if (transcriptDirPath) {
    sections.push(
      ["[Transcript]", transcriptDirPath, SESSION_TRANSCRIPT_READ_FILE_GUIDANCE].join("\n"),
    );
  }
  retained.push({
    role: "user",
    content: [
      { type: "text", text: wrapCompactContextBlock(sections.join("\n\n")), source: "harness" },
    ],
  });
  return retained;
}
