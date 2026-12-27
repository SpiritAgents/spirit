import { AcpConnectionPool, runAcpTurn } from "@spiritagent/acp-client";
import type { HarnessEvent, ProviderImplementation } from "@spiritagent/provider";
import { authorize } from "./authorization.js";
import { catalog, requireSystemPrompt } from "./catalog.js";
import { resolveCommand, signedIn } from "./cli.js";
import { bindMcp, normalizeEvent } from "./tools.js";

// agy 1.6.4 combines ACP text blocks into one user input step. Its default
// MaxTokensPerUserInputStep and byte estimator apply to the serialized step.
const USER_INPUT_STEP_TOKENS = 64_000;
const ESTIMATED_BYTES_PER_TOKEN = 3;
// ACP reports no remaining step budget. Spirit reserves 4 KiB for agy's XML
// wrappers, timestamp and variable settings notices (130–416 bytes observed).
const INPUT_METADATA_RESERVE_BYTES = 4 * 1024;
const MAX_PROMPT_BYTES =
  USER_INPUT_STEP_TOKENS * ESTIMATED_BYTES_PER_TOKEN - INPUT_METADATA_RESERVE_BYTES;

function turnUsage(meta: Record<string, unknown>) {
  const wrapper = meta.antigravity;
  if (!wrapper || typeof wrapper !== "object" || !("turnUsage" in wrapper)) return;
  const data = wrapper.turnUsage;
  if (!data || typeof data !== "object") return;
  const count = (key: string) => {
    const value = (data as Record<string, unknown>)[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined;
  };
  const inputTokens = count("inputTokens"),
    outputTokens = count("outputTokens"),
    totalTokens = count("totalTokens");
  if (inputTokens === undefined || outputTokens === undefined || totalTokens === undefined) return;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    thoughtTokens: count("thoughtTokens"),
    cachedReadTokens: count("cachedReadTokens"),
    cachedWriteTokens: count("cachedWriteTokens"),
  };
}

function nativePlan(event: HarnessEvent): Extract<HarnessEvent, { type: "plan" }> | undefined {
  if (
    event.type !== "tool" ||
    event.phase !== "done" ||
    event.tool.operation.kind !== "external" ||
    event.tool.operation.builtinTool !== "update_steps"
  )
    return;
  const input = event.tool.input;
  if (!input || typeof input !== "object" || Array.isArray(input) || !Array.isArray(input.steps))
    return;
  const entries: Extract<HarnessEvent, { type: "plan" }>["entries"] = [];
  for (const step of input.steps) {
    if (!step || typeof step !== "object" || Array.isArray(step) || typeof step.title !== "string")
      return;
    if (step.status === "skipped") continue;
    const status =
      step.status === "done" ? "completed" : step.status === "failed" ? "pending" : step.status;
    if (status !== "pending" && status !== "in_progress" && status !== "completed") return;
    entries.push({ title: step.title, status });
  }
  return { type: "plan", entries };
}

const antigravity: ProviderImplementation = {
  authorize,
  createInstance(ctx) {
    // session/close stops native background work. Resume the same worker
    // with fresh MCP endpoints while the owning thread remains warm.
    const pool = new AcpConnectionPool({ liveResume: true, idleMs: 5 * 60_000 });
    async function list(signal: AbortSignal) {
      return catalog(await resolveCommand(ctx.config), signal);
    }
    return {
      catalog: { list },
      dispose: () => pool.dispose(),
      async testConnection(signal) {
        if (!(await signedIn(await resolveCommand(ctx.config), signal)))
          throw new Error("Antigravity CLI is not signed in.");
        await list(signal);
      },
      harness: {
        async runTurn(request) {
          const bridge = bindMcp(request.mcpServers);
          // agy reports unreadable sessions as an internal error on resume. Only a subsequent
          // session/load can distinguish a missing session from a transient read failure.
          return runAcpTurn(
            await resolveCommand(ctx.config),
            {
              ...request,
              mcpServers: bridge.mcpServers,
              // Forward only to our own authenticated gateway. It runs Spirit hooks
              // and approval checks on the actual call before executing anything.
              requestPermission: async (tool) =>
                bridge.forwarded(tool) ? "allow" : request.requestPermission(tool),
              knobs: { ...request.knobs, mode: "default" },
              emit(event) {
                request.emit(normalizeEvent(event));
                const plan = nativePlan(event);
                if (plan) request.emit(plan);
              },
            },
            bridge.describe,
            {
              pool,
              maxPromptBytes: MAX_PROMPT_BYTES,
              initialMetaOnly: true,
              usageFromMeta: turnUsage,
              saveImage: async (data, mime) => (await ctx.assets.save(data, mime)).id,
              sessionMeta(capabilities) {
                requireSystemPrompt(capabilities);
                return { antigravity: { systemPrompt: { append: request.systemPrompt } } };
              },
              canLoadOnResumeError: (error, id) =>
                error.code === -32603 && error.message.startsWith(`Failed to read session ${id};`),
            },
          );
        },
      },
    };
  },
};

export function activate() {
  return { providers: { antigravity } };
}
