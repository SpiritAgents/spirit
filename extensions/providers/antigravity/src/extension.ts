import { AcpConnectionPool, runAcpTurn } from "@spiritagent/acp-client";
import type { ProviderImplementation } from "@spiritagent/provider";
import { authorize } from "./authorization.js";
import { catalog, requireSystemPrompt } from "./catalog.js";
import { resolveCommand, signedIn } from "./cli.js";
import { describeTool, normalizeEvent } from "./tools.js";

const antigravity: ProviderImplementation = {
  authorize,
  createInstance() {
    const pool = new AcpConnectionPool();
    async function list(signal: AbortSignal) {
      return catalog(await resolveCommand(), signal);
    }
    return {
      catalog: { list },
      dispose: () => pool.dispose(),
      async testConnection(signal) {
        if (!(await signedIn(await resolveCommand(), signal)))
          throw new Error("Antigravity CLI is not signed in.");
        await list(signal);
      },
      harness: {
        async runTurn(request) {
          // agy reports unreadable sessions as an internal error on resume. Only a subsequent
          // session/load can distinguish a missing session from a transient read failure.
          return runAcpTurn(
            await resolveCommand(),
            {
              ...request,
              knobs: { ...request.knobs, mode: "default" },
              emit: (event) => request.emit(normalizeEvent(event)),
            },
            describeTool,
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
