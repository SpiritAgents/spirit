import { AcpConnectionPool, runAcpTurn } from "@spiritagent/acp-client";
import type { ProviderImplementation } from "@spiritagent/provider";
import { authorize } from "./authorization.js";
import { catalog, requireSystemPrompt } from "./catalog.js";
import { resolveCommand, signedIn } from "./cli.js";
import { bindMcp, normalizeEvent } from "./tools.js";

const antigravity: ProviderImplementation = {
  authorize,
  createInstance(ctx) {
    const pool = new AcpConnectionPool();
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
              emit: (event) => request.emit(normalizeEvent(event)),
            },
            bridge.describe,
            {
              pool,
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
