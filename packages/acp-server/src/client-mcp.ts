import { randomUUID } from "node:crypto";
import { RequestError, type AgentSideConnection, type McpServer } from "@agentclientprotocol/sdk";
import { parseAcpMcpServers, type AcpMcpServer } from "@spiritagent/server";

function describe(server: AcpMcpServer): string {
  const label = JSON.stringify(server.name);
  if (server.type === "http") {
    const url = new URL(server.url);
    const endpoint = url.origin + url.pathname + (url.search ? "?…" : "");
    return `${label} — connect to ${endpoint} with headers ${JSON.stringify(Object.keys(server.headers))}`;
  }
  return `${label} — run ${JSON.stringify([server.command, ...server.args])} with inherited environment and overrides ${JSON.stringify(Object.keys(server.env))}`;
}

/** Approval belongs to one editor session and one working directory. No credentials are persisted. */
export class ClientMcp {
  readonly #wire: McpServer[];
  readonly #servers: AcpMcpServer[];
  #permission?: { root: string; allowed: boolean };
  #cancel: (() => void) | undefined;

  constructor(servers: McpServer[]) {
    this.#wire = structuredClone(servers);
    try {
      this.#servers = parseAcpMcpServers(this.#wire);
    } catch {
      throw RequestError.invalidParams(
        undefined,
        "Invalid MCP server configuration. Use stdio or HTTP with literal values.",
      );
    }
  }

  cancel(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }

  async authorize(connection: AgentSideConnection, sessionId: string, root: string) {
    if (!this.#servers.length) return;
    if (this.#permission?.root !== root) {
      this.cancel();
      let cancel!: () => void;
      const cancelled = new Promise<"cancelled">((resolve) => {
        cancel = () => resolve("cancelled");
      });
      this.#cancel = cancel;
      const response = connection
        .requestPermission({
          sessionId,
          toolCall: {
            toolCallId: randomUUID(),
            title: "Trust Editor MCP Servers",
            kind: "execute",
            status: "pending",
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: [
                    `Allow these editor-provided servers for this session in ${JSON.stringify(root)}? Local commands run with your account permissions. Servers can receive tool inputs.`,
                    ...this.#servers.map(describe),
                  ].join("\n"),
                },
              },
            ],
          },
          options: [
            { optionId: "allow", name: "Allow for This Session", kind: "allow_once" },
            { optionId: "reject", name: "Deny", kind: "reject_once" },
          ],
        })
        .then(
          ({ outcome }) => outcome.outcome === "selected" && outcome.optionId === "allow",
          () => false,
        );
      const allowed = await Promise.race([response, cancelled]);
      if (allowed === "cancelled" || this.#cancel !== cancel) return "cancelled" as const;
      this.#cancel = undefined;
      this.#permission = { root, allowed };
    }
    if (this.#permission.allowed) return { workspaceRoot: root, servers: this.#wire };
  }
}
